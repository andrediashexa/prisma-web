"use client"

import useSWR from "swr"

import { api } from "@/lib/api"
import { addressOf, type Classified } from "@/lib/contents"

/**
 * The content of each address or prefix of a table (#130), in one request: a map from the text as
 * given to its content. Empty while it loads or when none is known.
 */
export function useContentLabels(texts: string[]): Map<string, Classified> {
  const addresses = [...new Set(texts.map(addressOf).filter((a): a is string => !!a))].sort().slice(0, 2000)
  const { data } = useSWR<Classified[]>(
    addresses.length ? ["/contents/classify", addresses.join(",")] : null,
    () => api.post<Classified[]>("/contents/classify", { addresses }),
    { revalidateOnFocus: false, dedupingInterval: 60_000 },
  )
  return new Map((data ?? []).map((c) => [c.address, c]))
}
