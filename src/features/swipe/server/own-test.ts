/**
 * Experiment validity: the owner of a test and its active co-founders are never counted in it (server only).
 * `productAccess` (decks/server/access.ts) is the one rule for who they are.
 */
import type { ProductAccess } from "@/features/decks/members";
import { parseUserKey } from "../identity";
import type { SwipeDeck, UncountedReason } from "../types";

export type ProductAccessFn = (uid: string, productId: string) => Promise<ProductAccess>;

/** "owner" or "cofounder" when this swiper is on the deck's product team, else null. Guests and unknown decks are null. */
export async function ownTestReason(
  access: ProductAccessFn | undefined,
  deck: Pick<SwipeDeck, "productId">,
  swiperKey: string,
): Promise<UncountedReason | null> {
  const uid = parseUserKey(swiperKey);
  if (!access || !uid || !deck.productId) return null;
  return (await access(uid, deck.productId)) ?? null;
}
