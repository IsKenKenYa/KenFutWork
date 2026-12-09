"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback } from "react";
import { CanvasWorkspaceEditor } from "../../components/canvas-workspace-editor";
import { LoadingScreen } from "../../components/loading-screen";

function CanvasPageContent() {
  const searchParams = useSearchParams();
  const canvasId = searchParams.get("id");
  const editorMode = searchParams.get("editor") === "1";
  const router = useRouter();
  const handleRedirect = useCallback(
    (url: string) => {
      router.replace(url);
    },
    [router],
  );
  return (
    <CanvasWorkspaceEditor
      canvasId={canvasId}
      editorMode={editorMode}
      onRedirectToWorkbench={handleRedirect}
    />
  );
}

export default function CanvasPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <CanvasPageContent />
    </Suspense>
  );
}
