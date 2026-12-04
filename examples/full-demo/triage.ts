/**
 * @file The `triage_ticket` tool: sorts a support ticket with one Decisions call.
 *
 * `deps.decide` asks typed questions about some content and returns one typed
 * answer per question. Here a `noul` question (a yes/no with a 0–1 answer)
 * rates urgency, and a `choice` question picks the area. The endpoint is alpha
 * and may change. Copy this file into your own project to reuse it.
 */

import { z } from "zod";
import { Tool } from "@sftinc/openrouter-agent";

/** Rates a ticket's urgency and picks the area it belongs to. */
export const triageTicket = new Tool({
  name: "triage_ticket",
  description:
    "Triage a support ticket or incident report: how urgent it is and which area it belongs to. Use it when the user shares a ticket or incident report.",
  inputSchema: z.object({
    ticket: z.string().min(1).max(4000).describe("The full text of the ticket."),
  }),
  execute: async ({ ticket }, deps) => {
    const { answers } = await deps.decide({
      state: ticket,
      questions: {
        urgent: {
          type: "noul",
          instructions:
            "Is this ticket urgent: is something broken for many users, or is money or data at risk?",
          criteria: {
            true: "Many users are affected, or money or data is at risk.",
            false: "One user is affected, or it is a question, a request or a cosmetic issue.",
          },
        },
        area: {
          type: "choice",
          instructions: "Which area of the product does this ticket belong to?",
          criteria: {
            payments: "Charges, refunds, invoices and billing.",
            frontend: "What the user sees and clicks in the browser or app.",
            auth: "Sign-in, passwords, sessions and permissions.",
            infrastructure: "Outages, slowness, servers and deploys.",
            other: "Anything that fits none of the above.",
          },
        },
      },
    });
    return { content: answers, metadata: { answers } };
  },
  display: { title: "Triaging the ticket" },
});
