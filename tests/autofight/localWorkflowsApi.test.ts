import { describe, expect, it } from "vitest";

import {
  deleteLocalWorkflow,
  getLocalWorkflow,
  listLocalWorkflows,
  LocalWorkflowCommandError,
  LocalWorkflowRevisionConflictError,
  SAMPLE_WORKFLOW_JSON,
  saveLocalWorkflow,
} from "@/features/auto-fight";

describe("localWorkflows Trigger API client", () => {
  it("lists workflow summaries over the Trigger channel and degrades cleanly when offline or unsupported", async () => {
    const okResult = await listLocalWorkflows({
      invoker: async (command, payload) => {
        expect(command).toBe("list_local_workflows");
        expect(payload).toEqual({});
        return {
          status: "ok",
          data: {
            workflows: [
              {
                slug: "hovercraft_insane",
                sha256: "abc123",
                size_bytes: 2048,
                meta: {
                  name: "Hovercraft Insane P1",
                  students: ["Mika", "Himari"],
                  hub_version_id: "ver-001",
                },
              },
            ],
          },
        };
      },
    });
    expect(okResult.offline).toBe(false);
    expect(okResult.items).toHaveLength(1);
    expect(okResult.items[0]?.slug).toBe("hovercraft_insane");
    expect(okResult.items[0]?.name).toBe("Hovercraft Insane P1");
    expect(okResult.items[0]?.students).toEqual(["Mika", "Himari"]);
    expect(okResult.items[0]?.hubVersionId).toBe("ver-001");

    const disconnectedResult = await listLocalWorkflows({
      invoker: async () => {
        throw new LocalWorkflowCommandError(
          "CONNECTION_UNAVAILABLE",
          "Authenticated trigger channel is unavailable"
        );
      },
    });
    expect(disconnectedResult.offline).toBe(true);
    expect(disconnectedResult.items).toEqual([]);

    const unsupportedResult = await listLocalWorkflows({
      invoker: async () => ({
        status: "error",
        error: "Unsupported command 'list_local_workflows'",
      }),
    });
    expect(unsupportedResult.offline).toBe(true);
    expect(unsupportedResult.items).toEqual([]);
  });

  it("preserves lossless raw axis JSON bytes on getLocalWorkflow", async () => {
    const rawWithExtensions = JSON.stringify(
      {
        ...JSON.parse(SAMPLE_WORKFLOW_JSON),
        video_link: "https://www.bilibili.com/video/BV1test",
        custom_extension_note: "must-survive-verbatim",
      },
      null,
      2
    );

    const doc = await getLocalWorkflow("hovercraft_insane", {
      invoker: async (command, payload) => {
        expect(command).toBe("get_local_workflow");
        expect(payload).toEqual({ slug: "hovercraft_insane" });
        return {
          status: "ok",
          data: {
            slug: "hovercraft_insane",
            name: "Hovercraft Insane",
            raw_json: rawWithExtensions,
            sha256: "deadbeef01",
          },
        };
      },
    });

    expect(doc.rawJsonText).toBe(rawWithExtensions);
    expect(doc.sha256).toBe("deadbeef01");
  });

  it("sends save_local_workflow & delete_local_workflow over Trigger and maps REVISION_CONFLICT", async () => {
    let capturedCommand = "";
    let capturedPayload: Record<string, unknown> = {};
    const saved = await saveLocalWorkflow(
      {
        slug: "hovercraft_insane",
        rawJsonText: SAMPLE_WORKFLOW_JSON,
        expectedRevision: "prev-sha",
        baasCppCommit: "1533f32",
        resourceIdentity: "7e8ca936",
      },
      {
        invoker: async (command, payload) => {
          capturedCommand = command;
          capturedPayload = payload;
          return { status: "ok", data: { slug: "hovercraft_insane", sha256: "next-sha" } };
        },
      }
    );
    expect(capturedCommand).toBe("save_local_workflow");
    expect(capturedPayload.slug).toBe("hovercraft_insane");
    expect(capturedPayload.expected_revision).toBe("prev-sha");
    expect(capturedPayload.baas_cpp_commit).toBe("1533f32");
    expect(saved.sha256).toBe("next-sha");

    let caughtConflict: LocalWorkflowRevisionConflictError | null = null;
    try {
      await saveLocalWorkflow(
        {
          slug: "hovercraft_insane",
          rawJsonText: SAMPLE_WORKFLOW_JSON,
          expectedRevision: "stale-sha",
        },
        {
          invoker: async () => ({
            status: "error",
            code: "REVISION_CONFLICT",
            error: "Workflow file on disk does not match expected_revision",
            data: {
              current_revision: "disk-sha-999",
              current_sha256: "disk-sha-999",
            },
          }),
        }
      );
    } catch (err) {
      if (err instanceof LocalWorkflowRevisionConflictError) {
        caughtConflict = err;
      }
    }
    expect(caughtConflict).not.toBeNull();
    expect(caughtConflict?.currentSha256).toBe("disk-sha-999");

    let deletedPayload: Record<string, unknown> = {};
    await deleteLocalWorkflow("hovercraft_insane", "next-sha", {
      invoker: async (command, payload) => {
        expect(command).toBe("delete_local_workflow");
        deletedPayload = payload;
        return { status: "ok", data: { ok: true, slug: "hovercraft_insane" } };
      },
    });
    expect(deletedPayload).toEqual({
      slug: "hovercraft_insane",
      expected_revision: "next-sha",
    });
  });
});
