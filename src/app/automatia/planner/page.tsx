import type { Metadata } from "next";
import { AutomatiaClient } from "../AutomatiaClient";

export const metadata: Metadata = {
  title: "Automatia planner",
  description: "The earlier step-by-step planner.",
};

export default function PlannerPage() {
  return <AutomatiaClient />;
}
