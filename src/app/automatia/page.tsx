import type { Metadata } from "next";
import { AutomatiaClient } from "./AutomatiaClient";

export const metadata: Metadata = {
  title: "Automatia",
  description: "Describe an automation in plain language and preview the steps. Nothing runs.",
};

export default function AutomatiaPage() {
  return <AutomatiaClient />;
}
