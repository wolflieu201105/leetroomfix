(() => {
  if (window.__leetroomsLiteListenerInstalled) return;
  window.__leetroomsLiteListenerInstalled = true;

  const originalFetch = window.fetch;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const SUBMIT_WINDOW_MS = 10_000;
  let lastSubmissionId = null;
  const emitted = new Map();
  const pendingSubmits = new Map();

  window.fetch = async function leetroomsFetch(input, init) {
    const requestInfo = getFetchRequestInfo(input, init);
    const response = await originalFetch.apply(this, arguments);
    inspectResponse(requestInfo, response.clone());
    return response;
  };

  XMLHttpRequest.prototype.open = function leetroomsOpen(method, url) {
    this.__leetroomsLiteRequest = {
      method: String(method || "GET").toUpperCase(),
      url: String(url || location.href)
    };
    return originalOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function leetroomsSend(body) {
    this.addEventListener("load", () => {
      const requestInfo = this.__leetroomsLiteRequest;
      if (!requestInfo) return;

      inspectJson(requestInfo, parseJson(this.responseText));
    });
    return originalSend.apply(this, arguments);
  };

  function getFetchRequestInfo(input, init) {
    if (input instanceof Request) {
      return {
        method: String(init?.method || input.method || "GET").toUpperCase(),
        url: input.url
      };
    }

    return {
      method: String(init?.method || "GET").toUpperCase(),
      url: String(input || location.href)
    };
  }

  async function inspectResponse(requestInfo, response) {
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) return;

    try {
      inspectJson(requestInfo, await response.json());
    } catch {
      // LeetCode sometimes returns non-JSON error pages for failed requests.
    }
  }

  function inspectJson(requestInfo, payload) {
    if (!payload) return;

    const url = new URL(requestInfo.url, location.href);
    const endpoint = classifyEndpoint(url);

    if (requestInfo.method === "POST" && endpoint.kind === "submit") {
      const submissionId = findSubmissionId(payload);
      if (!submissionId) return;

      lastSubmissionId = submissionId;
      addPendingSubmit({
        questionSlug: endpoint.questionSlug || getQuestionSlugFromLocation(),
        submissionId,
        url: `${location.origin}/submissions/detail/${submissionId}/`,
        capturedAt: new Date().toISOString()
      });
      return;
    }

    if (endpoint.kind === "check") {
      const status = findStatus(payload);
      if (!isFinalSubmitStatus(status)) return;

      const submissionId = endpoint.submissionId || findSubmissionId(payload) || lastSubmissionId;
      if (!submissionId) return;

      lastSubmissionId = submissionId;
      emitFinalIfPending({
        kind: "judged",
        questionSlug: getQuestionSlugFromLocation(),
        submissionId,
        status,
        accepted: status === "Accepted",
        url: `${location.origin}/submissions/detail/${submissionId}/`,
        capturedAt: new Date().toISOString()
      });
      return;
    }

    if (endpoint.kind === "graphql") {
      const submission = findGraphqlSubmission(payload);
      if (!submission) return;
      if (!isFinalSubmitStatus(submission.status)) return;

      lastSubmissionId = submission.submissionId || lastSubmissionId;
      emitFinalIfPending({
        kind: "judged",
        questionSlug: submission.questionSlug || getQuestionSlugFromLocation(),
        submissionId: submission.submissionId || lastSubmissionId,
        status: submission.status,
        accepted: submission.status === "Accepted",
        url: submission.url || `${location.origin}/submissions/detail/${submission.submissionId || lastSubmissionId}/`,
        capturedAt: new Date().toISOString()
      });
    }
  }

  function addPendingSubmit(submission) {
    const existing = pendingSubmits.get(submission.submissionId);
    if (existing) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      pendingSubmits.delete(submission.submissionId);
    }, SUBMIT_WINDOW_MS);

    pendingSubmits.set(submission.submissionId, {
      ...submission,
      timer
    });
  }

  function emitFinalIfPending(finalEvent) {
    const pending = pendingSubmits.get(finalEvent.submissionId);
    if (!pending) return;

    clearTimeout(pending.timer);
    pendingSubmits.delete(finalEvent.submissionId);

    emit({
      kind: "submitted",
      questionSlug: pending.questionSlug || finalEvent.questionSlug,
      submissionId: pending.submissionId,
      status: "Submitted",
      accepted: false,
      url: pending.url,
      capturedAt: pending.capturedAt
    });
    emit(finalEvent);
  }

  function classifyEndpoint(url) {
    const pathname = url.pathname;

    const fullSubmitMatch = pathname.match(/^\/problems\/([^/]+)\/submit\/?$/);
    if (fullSubmitMatch) {
      return { kind: "submit", questionSlug: fullSubmitMatch[1] };
    }

    if (pathname.endsWith("/submit/") || pathname.endsWith("/submit")) {
      return { kind: "submit", questionSlug: getQuestionSlugFromLocation() };
    }

    const fullCheckMatch = pathname.match(/^\/submissions\/detail\/([^/]+)\/check\/?$/);
    if (fullCheckMatch) {
      return { kind: "check", submissionId: fullCheckMatch[1] };
    }

    if (pathname.endsWith("/check/") || pathname.endsWith("/check")) {
      return { kind: "check", submissionId: findSubmissionIdInPath(pathname) };
    }

    if (pathname.endsWith("/graphql/") || pathname.endsWith("/graphql")) {
      return { kind: "graphql" };
    }

    return { kind: "other" };
  }

  function findSubmissionId(payload) {
    const direct =
      payload.submission_id ||
      payload.submissionId ||
      payload.submission?.id ||
      payload.submission?.submission_id ||
      payload.data?.submission?.id ||
      payload.data?.submission?.submission_id;

    return direct ? String(direct) : null;
  }

  function findSubmissionIdInPath(pathname) {
    const detailMatch = pathname.match(/\/submissions\/detail\/([^/]+)/);
    return detailMatch ? detailMatch[1] : null;
  }

  function findStatus(payload) {
    const status =
      payload.status_msg ||
      payload.statusMsg ||
      payload.status ||
      payload.state ||
      payload.submission?.status_msg ||
      payload.submission?.status;

    return status ? String(status) : null;
  }

  function findGraphqlSubmission(payload) {
    const candidates = [];
    collectObjects(payload, candidates);

    for (const candidate of candidates) {
      const status = findStatus(candidate);
      const submissionId = findSubmissionId(candidate) || candidate.id;

      if (!status || !submissionId) continue;
      if (!looksLikeSubmission(candidate, status)) continue;

      return {
        submissionId: String(submissionId),
        questionSlug:
          candidate.questionSlug ||
          candidate.titleSlug ||
          candidate.question?.titleSlug ||
          null,
        status,
        url: candidate.url || `${location.origin}/submissions/detail/${submissionId}/`
      };
    }

    return null;
  }

  function collectObjects(value, objects) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) collectObjects(item, objects);
      return;
    }

    objects.push(value);

    for (const child of Object.values(value)) {
      collectObjects(child, objects);
    }
  }

  function looksLikeSubmission(candidate, status) {
    const statusText = String(status);
    return (
      "submission_id" in candidate ||
      "submissionId" in candidate ||
      "status_msg" in candidate ||
      "statusMsg" in candidate ||
      statusText === "Accepted" ||
      statusText === "Wrong Answer" ||
      statusText === "Compile Error" ||
      statusText === "Runtime Error" ||
      statusText === "Time Limit Exceeded"
    );
  }

  function isFinalSubmitStatus(status) {
    const normalized = String(status || "").toLowerCase();
    return (
      normalized === "accepted" ||
      normalized === "wrong answer" ||
      normalized === "compile error" ||
      normalized === "runtime error" ||
      normalized === "time limit exceeded" ||
      normalized === "memory limit exceeded" ||
      normalized === "output limit exceeded"
    );
  }

  function getQuestionSlugFromLocation() {
    return location.pathname.match(/^\/problems\/([^/]+)/)?.[1] || null;
  }

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  function emit(event) {
    if (!event.submissionId || !event.status) return;

    const key = `${event.submissionId}:${event.status}`;
    if (emitted.get(key)) return;
    emitted.set(key, true);

    if (emitted.size > 100) {
      const oldestKey = emitted.keys().next().value;
      emitted.delete(oldestKey);
    }

    window.postMessage(
      {
        source: "leetrooms-lite-listener",
        event
      },
      window.location.origin
    );
  }
})();
