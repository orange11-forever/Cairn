import assert from "node:assert/strict";
import test from "node:test";

import { createCairnClient, matchesComponentSchema } from "../src/index.ts";
import { matchesSchema } from "../src/validators.ts";

test("project structure requests require revisions including grouping beside ordinary fields", () => {
  assert.equal(matchesComponentSchema("StageCreateRequest", {name:"Design",position:0,expectedProjectRevision:1}),true);
  assert.equal(matchesComponentSchema("StageCreateRequest", {name:"Design",position:0}),false);
  assert.equal(matchesComponentSchema("StageUpdateRequest", {name:"Review",expectedRevision:1,expectedProjectRevision:2}),true);
  assert.equal(matchesComponentSchema("StageUpdateRequest", {expectedRevision:1,expectedProjectRevision:2}),false);
  assert.equal(matchesComponentSchema("MilestoneUpdateRequest", {description:null,acceptanceCriteria:null,dueAt:null,stageId:null,expectedRevision:1,expectedProjectRevision:2}),true);
  assert.equal(matchesComponentSchema("TaskUpdateRequest", {title:"X",milestoneId:null,expectedRevision:1}),false);
  assert.equal(matchesComponentSchema("TaskUpdateRequest", {title:"X",milestoneId:null,expectedRevision:1,expectedProjectRevision:2}),true);
});

test("grouping PATCH rejects a null project revision while ordinary legacy edits remain valid", () => {
  for (const field of ["stageId", "milestoneId"]) {
    for (const value of [null, "00000000-0000-4000-8000-000000006001"]) {
      const grouping = {expectedRevision: 1, expectedProjectRevision: null, [field]: value};
      assert.equal(matchesComponentSchema("TaskUpdateRequest", grouping), false, JSON.stringify(grouping));
      assert.equal(matchesComponentSchema("TaskUpdateRequest", {...grouping, title: "Keep"}), false);
      assert.equal(matchesComponentSchema("TaskUpdateRequest", {...grouping, expectedProjectRevision: 2}), true);
    }
  }
  assert.equal(matchesComponentSchema("TaskUpdateRequest", {expectedRevision: 1, title: "Legacy"}), true);
  assert.equal(matchesComponentSchema("TaskUpdateRequest", {expectedRevision: 1, title: "Legacy", expectedProjectRevision: null}), true);
});

test("generated full preview schema requires aliases, complete body and safe highlight shape", () => {
  const valid = { resourceId: "00000000-0000-4000-8000-000000005001", resourceVersionId: "00000000-0000-4000-8000-000000006001",
    title: "Manual", mediaType: "text/plain", format: "text", content: "first\nEOF", lineCount: 2, highlight: null };
  assert.equal(matchesComponentSchema("KnowledgeContent", valid), true);
  for (const field of Object.keys(valid)) {
    const missing = { ...valid }; delete missing[field];
    assert.equal(matchesComponentSchema("KnowledgeContent", missing), false, field);
  }
  assert.equal(matchesComponentSchema("KnowledgeContent", { ...valid, resource_id: valid.resourceId }), false);
  assert.equal(matchesComponentSchema("KnowledgeContent", { ...valid, lineCount: 20001 }), false);
  assert.equal(matchesComponentSchema("KnowledgeContent", { ...valid, format: "html" }), false);
  const highlight = { chunkId: "00000000-0000-4000-8000-000000007001", lineStart: 1, lineEnd: 1, text: "first", matchType: "exact" };
  assert.equal(matchesComponentSchema("KnowledgeContent", { ...valid, highlight }), true);
  assert.equal(matchesComponentSchema("KnowledgeContent", { ...valid, highlight: { ...highlight, lineStart: 0 } }), false);
  assert.equal(matchesComponentSchema("KnowledgeContent", { ...valid, highlight: { ...highlight, matchType: "guess" } }), false);
});

test("SDK uses credentialed fetch and the configured base URL", async () => {
  const calls = [];
  const identityFixture = {
    user: {
      id: "00000000-0000-4000-8000-000000001001",
      email: "demo@cairn.dev",
      displayName: "演示用户",
    },
    organization: {
      id: "00000000-0000-4000-8000-000000002001",
      slug: "cairn-demo",
      name: "Cairn Demo",
    },
    membership: { id: "00000000-0000-4000-8000-000000003001", role: "owner" },
    csrfToken: "csrf-test-token",
  };
  const client = createCairnClient({
    baseUrl: "http://identity.test",
    fetch: async (request) => {
      calls.push(request);
      return Response.json(identityFixture);
    },
  });

  await client.GET("/api/v1/session");

  assert.equal(calls[0].credentials, "include");
  assert.equal(new URL(calls[0].url).origin, "http://identity.test");
});

test("SDK validates identity responses from generated OpenAPI component schemas", () => {
  const valid = {
    user: {
      id: "00000000-0000-4000-8000-000000001001",
      email: "demo@cairn.dev",
      displayName: "演示用户",
    },
    organization: {
      id: "00000000-0000-4000-8000-000000002001",
      slug: "cairn-demo",
      name: "Cairn Demo",
    },
    membership: { id: "00000000-0000-4000-8000-000000003001", role: "owner" },
    csrfToken: "csrf-test-token",
  };

  assert.equal(matchesComponentSchema("IdentityContextResponse", valid), true);
  assert.equal(matchesComponentSchema("IdentityContextResponse", { ...valid, user: { ...valid.user, email: null } }), true);
  assert.equal(matchesComponentSchema("IdentityContextResponse", { ...valid, user: null }), false);
  assert.equal(
    matchesComponentSchema("IdentityContextResponse", {
      ...valid,
      organization: { ...valid.organization, id: "not-a-uuid" },
    }),
    false,
  );
});

test("SDK validates OpenAPI date-time formats before consumers parse them", () => {
  const membership = {
    id: "00000000-0000-4000-8000-000000003001",
    userId: "00000000-0000-4000-8000-000000001001",
    email: "member@example.com",
    displayName: "Member",
    role: "member",
    createdAt: "2026-08-10T09:30:00Z",
  };

  assert.equal(matchesComponentSchema("MembershipDetailResponse", membership), true);
  assert.equal(matchesComponentSchema("MembershipDetailResponse", { ...membership, email: null }), true);
  assert.equal(
    matchesComponentSchema("MembershipDetailResponse", {
      ...membership,
      createdAt: "2024-02-29T23:59:59.123456+08:00",
    }),
    true,
  );
  assert.equal(
    matchesComponentSchema("MembershipDetailResponse", {
      ...membership,
      createdAt: "1990-12-31T23:59:60Z",
    }),
    true,
  );
  assert.equal(
    matchesComponentSchema("MembershipDetailResponse", {
      ...membership,
      createdAt: "1991-01-01T00:59:60+01:00",
    }),
    true,
  );
  for (const createdAt of [
    "not-a-date",
    "2026-02-30T09:30:00Z",
    "2026-08-10",
    "2026-08-10T09:30:00",
    "2026-08-10T09:30:60Z",
    "2026-08-31T23:58:60Z",
    "1990-12-31T23:59:60+01:00",
  ]) {
    assert.equal(
      matchesComponentSchema("MembershipDetailResponse", { ...membership, createdAt }),
      false,
      createdAt,
    );
  }
});

test("SDK validates generated membership and ACL response schemas", () => {
  const membershipFixture = {
    id: "00000000-0000-4000-8000-000000003001",
    userId: "00000000-0000-4000-8000-000000001001",
    email: "member@example.com",
    displayName: "Member",
    role: "member",
    createdAt: "2026-08-10T09:30:00Z",
  };
  assert.equal(matchesComponentSchema("MembershipDetailResponse", membershipFixture), true);
  assert.equal(
    matchesComponentSchema("MembershipDetailResponse", {
      ...membershipFixture,
      id: "not-a-uuid",
    }),
    false,
  );
  assert.equal(
    matchesComponentSchema("MembershipDetailResponse", {
      ...membershipFixture,
      role: "operator",
    }),
    false,
  );

  const aclFixture = {
    id: "00000000-0000-4000-8000-000000006001",
    resourceType: "project",
    resourceId: "00000000-0000-4000-8000-000000004001",
    principalType: "user",
    principalId: "00000000-0000-4000-8000-000000001001",
    permission: "manage",
    grantedByType: "user",
    grantedById: "00000000-0000-4000-8000-000000001001",
    grantedAt: "2026-08-10T09:30:00Z",
  };
  assert.equal(matchesComponentSchema("AclEntryResponse", aclFixture), true);
  assert.equal(
    matchesComponentSchema("AclEntryResponse", { ...aclFixture, permission: "deny" }),
    false,
  );
  assert.equal(
    matchesComponentSchema("AclEntryResponse", { ...aclFixture, resourceId: "not-a-uuid" }),
    false,
  );
});

test("SDK validates generated knowledge source responses", () => {
  const source = {
    id: "00000000-0000-4000-8000-000000007001",
    projectId: "00000000-0000-4000-8000-000000004001",
    provider: "feishu",
    name: "Engineering handbook",
    documentId: "Doc123",
    credentialRef: "engineering_feishu",
    accessPolicy: "project_members",
    status: "configured",
    createdAt: "2026-09-19T07:30:00Z",
    updatedAt: "2026-09-19T07:30:00Z",
    disabledAt: null,
    syncIntervalSeconds: 300,
    nextSyncAt: "2026-09-19T07:35:00Z",
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastErrorCode: null,
    accessState: "unverified",
  };

  assert.equal(matchesComponentSchema("KnowledgeSourceResponse", source), true);
  assert.equal(matchesComponentSchema("KnowledgeSourceResponse", { ...source, accessState: "access_denied" }), true);
  assert.equal(matchesComponentSchema("KnowledgeSourceResponse", { ...source, accessState: "secret" }), false);
  assert.equal(
    matchesComponentSchema("KnowledgeSourceResponse", { ...source, accessPolicy: "private" }),
    false,
  );
  const { credentialRef: _missingCredentialRef, ...missingCredentialRef } = source;
  assert.equal(matchesComponentSchema("KnowledgeSourceResponse", missingCredentialRef), false);

  const page = { items: [source], nextCursor: null };
  assert.equal(matchesComponentSchema("KnowledgeSourcePage", page), true);
  assert.equal(matchesComponentSchema("KnowledgeSourcePage", { items: [source] }), false);
  assert.equal(
    matchesComponentSchema("KnowledgeSourcePage", {
      ...page,
      items: [{ ...source, status: "syncing" }],
    }),
    false,
  );
});

test("SDK accepts S1 answer citations and rejects legacy bracket citation IDs", () => {
  const citation = {
    id: "S1",
    resourceId: "00000000-0000-4000-8000-000000005092",
    resourceVersionId: "00000000-0000-4000-8000-000000006092",
    chunkId: "00000000-0000-4000-8000-000000007092",
    title: "Architecture",
    mediaType: "text/markdown",
    excerpt: "Architecture source excerpt",
    locator: { type: "text", lineStart: 3, lineEnd: 4 },
    score: 0.9,
  };
  const answer = {
    status: "answered", retrievalMode: "hybrid",
    paragraphs: [{ text: "Generated answer", citationIds: ["S1"] }], citations: [citation],
  };
  assert.equal(matchesComponentSchema("KnowledgeAnswerCitation", citation), true);
  assert.equal(matchesComponentSchema("KnowledgeAnswerCitation", { ...citation, id: "[1]" }), false);
  assert.equal(matchesComponentSchema("KnowledgeAnswerResponse", answer), true);
  assert.equal(matchesComponentSchema("KnowledgeAnswerResponse", {
    ...answer, paragraphs: [{ text: "Generated answer", citationIds: ["[1]"] }],
    citations: [{ ...citation, id: "[1]" }],
  }), false);
});

test("SDK validates strict Feishu source registration requests", () => {
  const request = {
    name: "Engineering handbook",
    documentId: "Doc123",
    credentialRef: "engineering_feishu",
    accessPolicy: "project_members",
  };

  assert.equal(matchesComponentSchema("FeishuSourceCreateRequest", request), true);
  assert.equal(matchesComponentSchema("FeishuSourceCreateRequest", { ...request, syncIntervalSeconds: 300 }), true);
  assert.equal(matchesComponentSchema("FeishuSourceCreateRequest", { ...request, syncIntervalSeconds: true }), false);
  const { accessPolicy: _missingPolicy, ...missingPolicy } = request;
  assert.equal(matchesComponentSchema("FeishuSourceCreateRequest", missingPolicy), false);
  assert.equal(
    matchesComponentSchema("FeishuSourceCreateRequest", { ...request, orgId: "forged" }),
    false,
  );
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { name: "Renamed" }), true);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { status: "disabled" }), true);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { credentialRef: "team", accessPolicy: "project_members" }), true);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { status: "configured", accessPolicy: "project_members" }), true);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { syncIntervalSeconds: null }), true);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { syncIntervalSeconds: false }), false);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { syncIntervalSeconds: 299 }), false);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { syncIntervalSeconds: 604801 }), false);
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { credentialRef: "invalid alias", accessPolicy: "project_members" }), false);
  for (const value of [
    {}, { accessPolicy: "project_members" }, { name: null }, { credentialRef: null },
    { status: null }, { accessPolicy: null, name: "Renamed" },
    { credentialRef: "team" }, { status: "configured" },
    { name: "Renamed", credentialRef: "team" },
    { syncIntervalSeconds: 300, status: "configured" },
  ]) {
    assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", value), false, JSON.stringify(value));
  }
  assert.equal(matchesComponentSchema("FeishuSourcePatchRequest", { documentId: "forged" }), false);
});

test("SDK sends credentialed Feishu source registration with CSRF and JSON body", async () => {
  const calls = [];
  const client = createCairnClient({
    baseUrl: "https://api.cairn.test",
    fetch: async (request) => {
      calls.push(request);
      return Response.json({}, { status: 201 });
    },
  });
  const projectId = "00000000-0000-4000-8000-000000004001";
  const body = {
    name: "Engineering handbook",
    documentId: "Doc123",
    credentialRef: "engineering_feishu",
    accessPolicy: "project_members",
  };

  await client.POST("/api/v1/projects/{project_id}/knowledge/sources/feishu", {
    params: { path: { project_id: projectId } },
    headers: { "X-CSRF-Token": "csrf-source-token" },
    body,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].credentials, "include");
  assert.equal(
    calls[0].url,
    `https://api.cairn.test/api/v1/projects/${projectId}/knowledge/sources/feishu`,
  );
  assert.equal(calls[0].headers.get("X-CSRF-Token"), "csrf-source-token");
  assert.deepEqual(await calls[0].json(), body);
});

test("SDK validates sync lifecycle payloads and strict empty queue requests", () => {
  const queued = {
    id: "00000000-0000-4000-8000-000000008001",
    projectId: "00000000-0000-4000-8000-000000004001",
    sourceId: "00000000-0000-4000-8000-000000007001",
    status: "queued", attempt: 0, createdAt: "2026-09-25T08:00:00Z",
    completedAt: null, errorCode: null, resourceId: null, resourceVersionId: null,
    trigger: "manual", failureCode: null, nextAttemptAt: null, resourceStatus: null,
  };
  assert.equal(matchesComponentSchema("KnowledgeSourceSyncCreateRequest", {}), true);
  for (const value of [null, [], { documentId: "forged" }, { credentialRef: "forged" }]) {
    assert.equal(matchesComponentSchema("KnowledgeSourceSyncCreateRequest", value), false);
  }
  for (const status of ["queued", "running", "completed", "failed"]) {
    assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", { ...queued, status }), true);
  }
  assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", {
    ...queued, status: "completed", attempt: 2, completedAt: "2026-09-25T08:01:00Z",
    resourceId: "00000000-0000-4000-8000-000000009001",
    resourceVersionId: "00000000-0000-4000-8000-000000009002",
  }), true);
  assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", {
    ...queued, status: "failed", trigger: "scheduled", failureCode: "feishu_access_denied",
    nextAttemptAt: null,
  }), true);
  assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", { ...queued, resourceStatus: "ready" }), true);
  assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", { ...queued, resourceStatus: "secret" }), false);
  assert.equal(matchesComponentSchema("KnowledgeSourceSyncPage", { items: [queued], nextCursor: null }), true);
  for (const [key, value] of [["status", "ready"], ["attempt", "1"], ["sourceId", "invalid"],
    ["resourceVersionId", "invalid"], ["createdAt", "invalid"], ["completedAt", "invalid"]]) {
    assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", { ...queued, [key]: value }), false);
  }
  for (const key of Object.keys(queued)) {
    const partial = { ...queued };
    delete partial[key];
    assert.equal(matchesComponentSchema("KnowledgeSourceSyncResponse", partial), false, key);
  }
});

test("SDK PATCH and sync-history calls use exact credentialed routes", async () => {
  const calls = [];
  const client = createCairnClient({
    baseUrl: "https://api.cairn.test",
    fetch: async (request) => {
      calls.push(request);
      return Response.json({}, { status: 200 });
    },
  });
  const path = { project_id: "00000000-0000-4000-8000-000000004001",
    source_id: "00000000-0000-4000-8000-000000007001" };
  const body = { status: "configured", accessPolicy: "project_members", syncIntervalSeconds: 300 };
  await client.PATCH("/api/v1/projects/{project_id}/knowledge/sources/{source_id}", {
    params: { path }, headers: { "X-CSRF-Token": "csrf-source-token" }, body,
  });
  await client.GET("/api/v1/projects/{project_id}/knowledge/sources/{source_id}/syncs", {
    params: { path, query: { limit: 10 } },
  });
  const base = `https://api.cairn.test/api/v1/projects/${path.project_id}/knowledge/sources/${path.source_id}`;
  assert.deepEqual(calls.map((request) => request.method), ["PATCH", "GET"]);
  assert.equal(calls[0].url, base);
  assert.equal(calls[1].url, `${base}/syncs?limit=10`);
  assert.equal(calls[0].headers.get("X-CSRF-Token"), "csrf-source-token");
  assert.deepEqual(await calls[0].json(), body);
  assert.ok(calls.every((request) => request.credentials === "include"));
});

test("SDK queues and polls sync with exact routes, credentials, CSRF and empty JSON", async () => {
  const calls = [];
  const client = createCairnClient({
    baseUrl: "https://api.cairn.test",
    fetch: async (request) => {
      calls.push(request);
      return Response.json({}, { status: request.method === "POST" ? 202 : 200 });
    },
  });
  const path = { project_id: "00000000-0000-4000-8000-000000004001",
    source_id: "00000000-0000-4000-8000-000000007001" };
  const sync_id = "00000000-0000-4000-8000-000000008001";
  await client.POST("/api/v1/projects/{project_id}/knowledge/sources/{source_id}/syncs", {
    params: { path }, headers: { "X-CSRF-Token": "csrf-sync-token" }, body: {},
  });
  await client.GET("/api/v1/projects/{project_id}/knowledge/sources/{source_id}/syncs/{sync_id}", {
    params: { path: { ...path, sync_id } },
  });
  assert.equal(calls.length, 2);
  const base = `https://api.cairn.test/api/v1/projects/${path.project_id}/knowledge/sources/${path.source_id}/syncs`;
  assert.equal(calls[0].url, base);
  assert.equal(calls[1].url, `${base}/${sync_id}`);
  assert.deepEqual(calls.map((request) => request.method), ["POST", "GET"]);
  assert.equal(calls[0].headers.get("X-CSRF-Token"), "csrf-sync-token");
  assert.equal(calls[0].headers.get("Content-Type"), "application/json");
  assert.deepEqual(await calls[0].json(), {});
  assert.equal(calls[1].body, null);
  assert.ok(calls.every((request) => request.credentials === "include"));
});

test("registration SDK preserves passwords and validates direct signup responses", async () => {
  const calls = [];
  const client = createCairnClient({ baseUrl: "https://api.cairn.test", fetch: async request => {
    calls.push(request);
    if (request.method === "GET") return Response.json({ enabled: true });
    if (new URL(request.url).pathname === "/api/v1/auth/register") return Response.json({ message: "created" }, { status: 201 });
    return Response.json({ code: "email_flow_disabled", message: "disabled", traceId: "trace" }, { status: 410 });
  } });
  await client.GET("/api/v1/auth/registration");
  const created = await client.POST("/api/v1/auth/register", { body: { email: "new@example.com", password: "  original-password-2026  " } });
  assert.equal(created.response.status, 201);
  assert.deepEqual(created.data, { message: "created" });
  assert.ok(calls.every(request => request.credentials === "include"));
  assert.equal((await calls[1].json()).password, "  original-password-2026  ");
  assert.equal(matchesComponentSchema("RegistrationAvailability", { enabled: true }), true);
  assert.equal(matchesComponentSchema("RegistrationAvailability", {}), false);
  assert.equal(matchesComponentSchema("RegistrationCreated", { message: "created" }), true);
  assert.equal(matchesComponentSchema("RegistrationCreated", {}), false);
  for (const path of ["register/resend", "register/verify", "password/reset/request", "password/reset/confirm"]) {
    const retired = await client.POST(`/api/v1/auth/${path}`);
    assert.equal(retired.data, undefined);
    assert.equal(retired.error.code, "email_flow_disabled");
    assert.equal(retired.response.status, 410);
  }
});

test("task edit request matcher requires revision plus an editable field and preserves nullable clearing", () => {
  const accepted = [
    { expectedRevision: 1, title: "Updated" }, { expectedRevision: 1, description: "Details" },
    { expectedRevision: 1, description: null }, { expectedRevision: 1, assigneeUserId: "00000000-0000-4000-8000-000000001001" },
    { expectedRevision: 1, assigneeUserId: null }, { expectedRevision: 1, priority: "critical" },
    { expectedRevision: 1, dueAt: "2026-10-05T09:00:00+08:00" }, { expectedRevision: 1, dueAt: null },
    { expectedRevision: 1, acceptanceCriteria: "Observable" }, { expectedRevision: 1, acceptanceCriteria: null },
  ];
  for (const body of accepted) assert.equal(matchesComponentSchema("TaskUpdateRequest", body), true, JSON.stringify(body));
  for (const body of [{}, { expectedRevision: 1 }, { title: "Updated" }, { expectedRevision: 0, title: "Updated" },
    { expectedRevision: 1, title: null }, { expectedRevision: 1, priority: null }, { expectedRevision: 1, status: "done" },
    { expectedRevision: 1, description: null, extra: "forbidden" }]) {
    assert.equal(matchesComponentSchema("TaskUpdateRequest", body), false, JSON.stringify(body));
  }
});

test("structure lifecycle runtime schema rejects coercion and mixed updates", () => {
  for (const name of ["StageUpdateRequest", "MilestoneUpdateRequest"]) {
    const base = {expectedRevision: 1, expectedProjectRevision: 2};
    for (const archived of [true, false]) assert.equal(matchesComponentSchema(name, {...base, archived}), true);
    for (const archived of [null, "true", "false", 0, 1]) assert.equal(matchesComponentSchema(name, {...base, archived}), false);
    for (const ordinary of [{name: "X"}, {position: 0}, {stageId: null}, {dueAt: null}, {description: null}]) {
      assert.equal(matchesComponentSchema(name, {...base, archived: true, ...ordinary}), false);
    }
  }
});

test("schedule dates use valid pure calendar dates and effort minutes reject coercion", () => {
  const row={taskId:"00000000-0000-4000-8000-000000005001",startOffsetMinutes:0,endOffsetMinutes:60,startDate:"2026-10-26",endDate:"2026-10-26"};
  assert.equal(matchesComponentSchema("ScheduledTask",row),true);
  for(const startDate of ["2026-02-30","0000-01-01","2026-10-26T00:00:00Z","2026-1-01"])assert.equal(matchesComponentSchema("ScheduledTask",{...row,startDate}),false,startDate);
  assert.equal(matchesComponentSchema("ScheduledTask",{...row,startDate:"2024-02-29"}),true);
  for(const remainingEffortMinutes of [-1,true,1.5,2147483648])assert.equal(matchesComponentSchema("TaskUpdateRequest",{expectedRevision:1,remainingEffortMinutes}),false);
  assert.equal(matchesComponentSchema("TaskUpdateRequest",{expectedRevision:1,remainingEffortMinutes:0,estimatedEffortMinutes:null}),true);
});

test("runtime validator enforces array minItems and maxItems bounds", () => {
  const capacityBase = { expectedProjectRevision: 1, dailyCapacityMinutes: 480 };
  assert.equal(matchesComponentSchema("ProjectCapacityUpdateRequest", { ...capacityBase, workingWeekdays: [] }), false);
  assert.equal(matchesComponentSchema("ProjectCapacityUpdateRequest", { ...capacityBase, workingWeekdays: [1] }), true);
  assert.equal(
    matchesComponentSchema("ProjectCapacityUpdateRequest", { ...capacityBase, workingWeekdays: [1, 2, 3, 4, 5, 6, 7] }),
    true,
  );
  assert.equal(
    matchesComponentSchema("ProjectCapacityUpdateRequest", { ...capacityBase, workingWeekdays: [1, 2, 3, 4, 5, 6, 7, 1] }),
    false,
  );

  assert.equal(matchesComponentSchema("KnowledgeAnswerParagraph", { text: "Grounded", citationIds: [] }), false);
  assert.equal(
    matchesComponentSchema("KnowledgeAnswerParagraph", {
      text: "Grounded",
      citationIds: ["S1", "S2", "S3", "S4", "S5", "S6"],
    }),
    true,
  );
  assert.equal(
    matchesComponentSchema("KnowledgeAnswerParagraph", {
      text: "Grounded",
      citationIds: ["S1", "S2", "S3", "S4", "S5", "S6", "S7"],
    }),
    false,
  );

  assert.equal(matchesSchema({ type: "array", minItems: 0, maxItems: 0 }, []), true);
  assert.equal(matchesSchema({ type: "array", minItems: 0, maxItems: 0 }, ["x"]), false);
});

test("runtime validator enforces schema-valued additionalProperties on map objects", () => {
  const uploadBase = {
    uploadId: "00000000-0000-4000-8000-000000005001",
    itemId: "00000000-0000-4000-8000-000000005002",
    url: "https://storage.cairn.test/upload",
    expiresAt: "2026-10-26T09:00:00Z",
  };
  assert.equal(matchesComponentSchema("UploadInstruction", { ...uploadBase, headers: {} }), true);
  assert.equal(
    matchesComponentSchema("UploadInstruction", {
      ...uploadBase,
      headers: { "Content-Type": "text/markdown", "X-Amz-Meta-Tag": "v1" },
    }),
    true,
  );
  assert.equal(
    matchesComponentSchema("UploadInstruction", { ...uploadBase, headers: { "Content-Length": 128 } }),
    false,
  );
  assert.equal(
    matchesComponentSchema("UploadInstruction", { ...uploadBase, headers: { "X-Null": null } }),
    false,
  );

  const mixedSchema = {
    type: "object",
    properties: {
      count: { type: "integer" },
    },
    required: ["count"],
    additionalProperties: { type: "string", format: "uuid" },
  };
  assert.equal(
    matchesSchema(mixedSchema, {
      count: 2,
      stageA: "00000000-0000-4000-8000-000000006001",
      toString: "00000000-0000-4000-8000-000000006002",
    }),
    true,
  );
  assert.equal(matchesSchema(mixedSchema, { count: 2, stageA: "not-a-uuid" }), false);
  assert.equal(matchesSchema(mixedSchema, { count: "00000000-0000-4000-8000-000000006001" }), false);
});

test("runtime validator handles enum and const even when type is omitted", () => {
  const typelessEnum = { enum: ["draft", 1, null] };
  assert.equal(matchesSchema(typelessEnum, "draft"), true);
  assert.equal(matchesSchema(typelessEnum, 1), true);
  assert.equal(matchesSchema(typelessEnum, null), true);
  assert.equal(matchesSchema(typelessEnum, "other"), false);
  assert.equal(matchesSchema(typelessEnum, false), false);

  assert.equal(matchesSchema({ const: "v1" }, "v1"), true);
  assert.equal(matchesSchema({ const: "v1" }, "v2"), false);
  assert.equal(matchesSchema({ const: null }, null), true);
  assert.equal(matchesSchema({ const: null }, undefined), false);
  assert.equal(matchesSchema({ const: 42 }, 42), true);
  assert.equal(matchesSchema({ const: 42 }, "42"), false);

  assert.equal(matchesSchema({ enum: ["a", 1], type: "string" }, "a"), true);
  assert.equal(matchesSchema({ enum: ["a", 1], type: "string" }, 1), false);
  assert.equal(matchesSchema({ const: "x", type: "unknown-type" }, "x"), false);
});

test("runtime validator caches compiled pattern regular expressions", () => {
  const pattern = "^cache-probe-[0-9]{3}$";
  const schema = { type: "string", pattern };
  const OriginalRegExp = globalThis.RegExp;
  let compilations = 0;

  globalThis.RegExp = new Proxy(OriginalRegExp, {
    construct(target, args, newTarget) {
      if (args[0] === pattern) compilations += 1;
      return Reflect.construct(target, args, newTarget);
    },
  });

  try {
    assert.equal(matchesSchema(schema, "cache-probe-001"), true);
    assert.equal(matchesSchema(schema, "cache-probe-999"), true);
    assert.equal(matchesSchema(schema, "cache-probe-abc"), false);
    assert.equal(matchesSchema(schema, "cache-probe-1234"), false);
  } finally {
    globalThis.RegExp = OriginalRegExp;
  }

  assert.equal(compilations, 1);
});
