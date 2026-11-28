"use client";

import * as React from "react";

import type { ResultsPayload } from "@/features/results/types";

import { resultsJson } from "./api";

/** The browser's IANA time zone, for bucketing "Swipes by day". */
function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/** Results for one deck, loaded with the sign-in token. */
export function useDeckResults(deckId: string) {
  const [data, setData] = React.useState<ResultsPayload | undefined>();
  const [error, setError] = React.useState<string>();

  React.useEffect(() => {
    let cancelled = false;
    resultsJson<ResultsPayload>(`/api/results/${encodeURIComponent(deckId)}?tz=${encodeURIComponent(viewerTimeZone())}`)
      .then((d) => !cancelled && setData(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [deckId]);

  return { data, error };
}
