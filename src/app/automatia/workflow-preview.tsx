"use client";

import { useEffect, useRef, useState } from "react";
import type { WorkflowFile } from "@/lib/n8n-workflow";

/** n8n's official read-only canvas. ISC licensed. It draws the workflow in an iframe from n8n's preview host. */
const PREVIEW_SRC = "https://n8n-preview-service.internal.n8n.cloud/workflows/demo";

type DemoElement = HTMLElement & { workflow: string };

function parseMessage(value: string): { command?: string } | null {
  try {
    const data = JSON.parse(value) as { command?: string };
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function WorkflowPreview({ workflow, tall = false }: { workflow: WorkflowFile; tall?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const json = JSON.stringify(workflow);

  useEffect(() => {
    let gone = false;
    let sawReady = false;
    const onMessage = (event: MessageEvent) => {
      if (!String(event.origin).endsWith("n8n.cloud")) return;
      const data = typeof event.data === "string" ? parseMessage(event.data) : event.data;
      if (!data || typeof data !== "object" || !("command" in data)) return;
      if (data.command === "n8nReady") {
        sawReady = true;
        if (!gone) setState("ready");
      } else if (data.command === "error") {
        if (!gone) setState("failed");
      }
    };
    window.addEventListener("message", onMessage);
    const giveUp = window.setTimeout(() => {
      if (!gone && !sawReady) setState("failed");
    }, 12000);
    void import("@n8n_io/n8n-demo-component")
      .then(() => {
        if (gone || !host.current) return;
        const demo = document.createElement("n8n-demo") as DemoElement;
        demo.workflow = json;
        demo.setAttribute("src", PREVIEW_SRC);
        demo.setAttribute("theme", "light");
        demo.setAttribute("hidecanvaserrors", "true");
        demo.setAttribute("collapseformobile", "false");
        demo.setAttribute("frame", "false");
        demo.style.setProperty("--n8n-workflow-min-height", tall ? "70vh" : "280px");
        demo.style.display = "block";
        demo.style.width = "100%";
        host.current.replaceChildren(demo);
      })
      .catch(() => {
        if (!gone) setState("failed");
      });
    return () => {
      gone = true;
      window.removeEventListener("message", onMessage);
      window.clearTimeout(giveUp);
    };
  }, [json, tall]);

  return (
    <div data-workflow-preview={state}>
      {state === "failed" ? (
        <p className="rounded-2xl bg-gold-soft px-3 py-3 text-sm">The picture of this workflow didn't load. You can still read what it'll do.</p>
      ) : (
        <div className="overflow-hidden rounded-2xl bg-panel ring-1 ring-line">
          {state === "loading" ? <p className="px-3 pt-3 text-sm text-muted">Drawing the workflow…</p> : null}
          <div ref={host} className={tall ? "min-h-[70vh]" : "min-h-[280px]"} />
        </div>
      )}
    </div>
  );
}
