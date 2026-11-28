import Link from "next/link";
import type { ReactNode } from "react";

import { validateAppPath } from "../app-map";

/**
 * A tiny, safe markdown renderer for assistant text: **bold**, `code`, - or 1. lists and [text](/app/path) links.
 * No raw HTML is ever rendered (text goes through React as text), and a link only becomes a link when its path is a real
 * app route (validateAppPath); anything else shows as plain text.
 */
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g;

function inline(text: string, keyBase: string): ReactNode[] {
  return text.split(INLINE).map((chunk, i) => {
    const key = `${keyBase}-${i}`;
    if (chunk.startsWith("**") && chunk.endsWith("**") && chunk.length > 4) return <strong key={key}>{chunk.slice(2, -2)}</strong>;
    if (chunk.startsWith("`") && chunk.endsWith("`") && chunk.length > 2) {
      return (
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {chunk.slice(1, -1)}
        </code>
      );
    }
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(chunk);
    if (link) {
      const check = validateAppPath(link[2]);
      return check.ok ? (
        <Link key={key} href={check.path} className="font-medium underline underline-offset-2 hover:text-accent">
          {link[1]}
        </Link>
      ) : (
        <span key={key}>{link[1]}</span>
      );
    }
    return chunk;
  });
}

export function Markdown({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {blocks.map((block, bi) => {
        const lines = block.split("\n");
        const bullets = lines.every((l) => /^\s*[-*]\s+/.test(l));
        const numbered = lines.every((l) => /^\s*\d+[.)]\s+/.test(l));
        if (bullets || numbered) {
          const Tag = numbered ? "ol" : "ul";
          return (
            <Tag key={bi} className={numbered ? "list-decimal space-y-1 pl-5" : "list-disc space-y-1 pl-5"}>
              {lines.map((l, li) => (
                <li key={li}>{inline(l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""), `${bi}-${li}`)}</li>
              ))}
            </Tag>
          );
        }
        return (
          <p key={bi} className="whitespace-pre-line">
            {inline(block, String(bi))}
          </p>
        );
      })}
    </div>
  );
}
