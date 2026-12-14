export type HandoffCoverage = {
  messages: number; tools: number; shortened: number; attachments: number;
  compacted: boolean; files: number; segments: number;
};
export type HandoffResult = {
  id: string; status: "running" | "ready" | "failed";
  summary: string; coverage: HandoffCoverage; error: string; cached?: boolean;
};
