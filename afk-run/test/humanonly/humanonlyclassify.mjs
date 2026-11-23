/**
 * Seam: the classifier half of the #698 acceptance. The container's real refusal
 * text is fed back through the classifier the AFK queue uses, so the acceptance
 * covers the chain the host suites can only simulate — a real error the
 * classifier cannot read is a blocked ticket filed as a failure.
 */
import assert from "node:assert/strict";

function transcriptOf(refusals) {
  return [
    refusals
      .map(({ command, text }) =>
        [
          JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command } }] } }),
          JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [{ type: "text", text }] } }),
        ].join("\n"),
      )
      .join("\n"),
  ];
}

export async function assertClassifies({ refusals, repo, t }) {
  const { humanOnlySurface } = await import("../../src/humanonlymounts.mjs");
  const { humanOnlyDenial } = await import("../../src/humanonlydenial.mjs");
  const { blockedLine } = await import("../../src/sessionrecord.mjs");
  const surface = humanOnlySurface(repo.dir);
  for (const { what, command, text } of refusals) {
    const transcripts = transcriptOf([{ command, text }]);
    const hit = humanOnlyDenial({ surface, transcripts });
    assert.ok(
      what && hit,
      `the real mount refusal behind "${what}" must classify as a human-only write denial — a real error text the classifier cannot read is a blocked ticket filed as a failure:\n${text.split("\n").slice(0, 4).join("\n")}`,
    );
    assert.match(
      blockedLine({ ticket: 698, denial: hit }),
      /^AFK queue: #698 blocked — a write to the human-only path `/,
      "the classification hands the queue the blocked sentence it writes",
    );
    t.diagnostic(`"${what}" classifies as ${hit} — the queue writes the blocked line and skips the ticket`);
  }
}
