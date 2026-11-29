import type { Metadata } from "next";
import { AutomatiaClient } from "./AutomatiaClient";

export const metadata: Metadata = {
  title: "Automatia",
  description: "Describe an automation in plain language. Automatia asks before it runs anything.",
};

export default function AutomatiaPage() {
  return <AutomatiaClient />;
}
