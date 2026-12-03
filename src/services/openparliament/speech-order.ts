/** @fileoverview Stable candidate windows over OpenParliament's timestamp-only speech ordering. */
import { malformed } from './parsing.js';
import type { PageInput, SourcePage, Speech } from './types.js';

type SpeechQuery = PageInput & {
  time?: string;
  document?: string;
  rankOnly?: (index: number) => boolean;
};
type Candidate = { time: string; speech: Speech | null };
type ReadPage = (query: SpeechQuery) => Promise<SourcePage<Candidate>>;

const byUrl = (a: Speech, b: Speech) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);
const fullSpeech = ({ speech }: Candidate) => speech ?? malformed('speech.candidate');

async function exactGroup(read: ReadPage, time: string, observed: readonly Speech[]) {
  const candidates = new Map(observed.map((speech) => [speech.url, speech]));
  /** Exact time gives a stable count even when paging permutes the identities. */
  async function collect(document?: string) {
    let offset = 0;
    for (;;) {
      const page = await read({ offset, limit: 500, time, ...(document ? { document } : {}) });
      for (const candidate of page.objects) {
        const speech = fullSpeech(candidate);
        if (
          speech.time !== time ||
          (document && new URL(speech.debateUrl ?? speech.url).pathname !== document)
        )
          return malformed('speech.tie_scope');
        candidates.set(speech.url, speech);
      }
      const end = offset + page.objects.length;
      if (page.nextOffset === null) return end;
      if (page.nextOffset !== end) return malformed('speech.tie_offset');
      offset = end;
    }
  }
  const count = await collect();
  if (candidates.size < count) {
    const documents = new Set(
      [...candidates.values()].flatMap(({ debateUrl }) =>
        debateUrl ? [new URL(debateUrl).pathname] : [],
      ),
    );
    for (const document of documents) {
      await collect(document);
      if (candidates.size >= count) break;
    }
  }
  if (count !== candidates.size) return malformed('speech.tie_count');
  return [...candidates.values()].sort(byUrl);
}

/** The closest preceding rank is known to be inside the group, so seek its start by timestamp. */
async function groupStart(read: ReadPage, time: string, offset: number, size: number) {
  let first = Math.max(0, offset - size + 1);
  let last = offset - 1;
  while (first < last) {
    const middle = first + Math.floor((last - first) / 2);
    const probe = (await read({ offset: middle, limit: 1, rankOnly: () => true })).objects[0];
    if (!probe || probe.time < time) return malformed('speech.tie_boundary');
    if (probe.time === time) last = middle;
    else first = middle + 1;
  }
  return first;
}

/** Get an ordinal window in descending source time and ascending unique URL within equal times. */
export async function orderSpeechWindow(input: PageInput, read: ReadPage) {
  const { offset, limit } = input;
  const prefix = offset === 0 ? 0 : 1;
  const window = await read({
    offset: offset - prefix,
    limit: limit + prefix + 1,
    rankOnly: (index) => index < prefix || index === prefix + limit,
  });
  const end = Math.min(window.objects.length, prefix + limit);
  const nextOffset = end < window.objects.length ? offset + limit : window.nextOffset;

  /** Resolve a clipped group only if the caller reaches it before filling its result page. */
  async function* objects() {
    for (let start = prefix, speech = window.objects[start]; speech && start < end; ) {
      const { time } = speech;
      let stop = start + 1;
      while (stop < end && window.objects[stop]?.time === time) stop++;
      const group = window.objects.slice(start, stop).map(fullSpeech);
      const clippedBefore = start === prefix && window.objects[start - 1]?.time === time;
      const clippedAfter = stop === end && window.objects[stop]?.time === time;
      if (clippedBefore || clippedAfter) {
        const complete = await exactGroup(read, time, group);
        const rank = offset + start - prefix;
        const first = clippedBefore
          ? clippedAfter
            ? await groupStart(read, time, rank, complete.length)
            : rank + group.length - complete.length
          : rank;
        const skip = rank - first;
        if (skip < 0 || skip + group.length > complete.length)
          return malformed('speech.tie_boundary');
        yield* complete.slice(skip, skip + group.length);
      } else {
        yield* group.sort(byUrl);
      }
      start = stop;
      speech = window.objects[start];
    }
  }

  return { objects: objects(), length: Math.max(0, end - prefix), nextOffset };
}
