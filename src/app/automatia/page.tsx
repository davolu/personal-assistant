import type { Metadata } from "next";
import { AutomatiaClient } from "./AutomatiaClient";
import { TemplateChat } from "./template-chat";

export const metadata: Metadata = {
  title: "Automatia",
  description: "Describe an automation in plain language. Automatia turns it into a workflow you can import.",
};

export default async function AutomatiaPage({ searchParams }: { searchParams: Promise<{ planner?: string }> }) {
  const params = await searchParams;
  if (params.planner === "1") return <AutomatiaClient />;
  return <TemplateChat />;
}
