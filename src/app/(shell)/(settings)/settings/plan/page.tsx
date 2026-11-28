import { Icon, IconLabel } from "@/shared/ui/icon";
import { Check } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Card } from "@/shared/ui/card";
import { DecksLeftCard } from "@/features/decks/ui/decks-left";
import { cn } from "@/shared/lib/utils";
import { PLANS } from "@/shared/lib/plans";

export const metadata = { title: "Plan" };

/**
 * F3 Deck plans (phone 04, web 06). Everyone is on the Flagsmith Hackathon plan; paid plans say "Coming soon"
 * (billing is not built, no deck limit is enforced).
 */
export const dynamic = "force-dynamic";

export default function DeckPlansPage() {

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground">
        One test has 2 or 3 versions. You are on the Flagsmith Hackathon plan today. The other plans are planned, not on sale yet, and their limits may change.
      </p>

      <DecksLeftCard />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {PLANS.map((p) => (
          <Plan key={p.id} name={p.name} price={p.price} unit={p.unit} perks={p.perks} badge={p.badge} current={p.status === "current"} soon={p.status === "soon"} />
        ))}
      </div>

      <p className="text-sm text-muted-foreground">Plans marked Coming soon are not built yet; prices are placeholders and none of their limits are enforced.</p>
    </div>
  );
}

function Plan({
  name,
  price,
  unit,
  perks,
  current,
  badge,
  soon,
}: {
  name: string;
  price: string;
  unit?: string;
  perks: string[];
  current?: boolean;
  badge?: string;
  /** Not available yet (billing is not built): shows "Coming soon" instead of a buy button. */
  soon?: boolean;
}) {
  return (
    <Card className={cn("flex flex-col p-5", current && "border-accent")}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight"><IconLabel icon="plan">{name}</IconLabel></h2>
        {current ? <span className="shrink-0 rounded-md bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">Current plan</span> : null}
        {badge ? <span className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">{badge}</span> : null}
      </div>
      <p className="mb-4 flex flex-wrap items-baseline gap-x-2 text-4xl font-extrabold tracking-tight">
        {price}{unit ? <span className="text-base font-medium text-muted-foreground">{unit}</span> : null}
      </p>
      <ul className="mb-5 space-y-2.5 md:min-h-[8.5rem]">
        {perks.map((perk) => (
          <li key={perk} className="flex items-center gap-3">
            <Check className="size-4 text-accent" /> {perk}
          </li>
        ))}
      </ul>
      {soon ? (
        <Button variant="outline" className="mt-auto w-full md:w-fit" disabled type="button">
          <Icon icon="statusSoon" /> Coming soon
        </Button>
      ) : null}
    </Card>
  );
}
