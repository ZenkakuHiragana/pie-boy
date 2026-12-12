/**
 * The pages of a YouTube search, kept for the search they belong to (radio-search.ts).
 *
 * ytdl-core reads a search page after page from its first, following the token each page
 * gives for the next, and keeps that token to itself: more of a search is read from its
 * first page again. Kept here, the pages read before are not asked of YouTube again, so
 * that more costs the new pages only. YouTube gives a page another token each time it is
 * asked, and a kept page gives the same, so the results read before keep their order too.
 * A search page is a few hundred kilobytes; the pages go with their search (clear).
 */

/** A response as kept: its body read whole, to be given again. */
interface Kept {
  status: number;
  statusText: string;
  contentType: string | null;
  body: string;
}

export interface SearchPages {
  /** A fetch for ytdl-core: search requests answered from the pages kept, the rest passed on. */
  readonly fetch: typeof fetch;
  /** Drop the pages kept, as their search is dropped. A read under way keeps none. */
  clear(): void;
}

/** `net`: the fetch that reaches YouTube; the global one as it is at each request by default. */
export function searchPages(net: typeof fetch = (input, init) => globalThis.fetch(input, init)): SearchPages {
  let pages = new Map<string, Promise<Kept>>();
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body = init?.body;
    // ytdl-core posts its requests to the YouTube API with a body of JSON text.
    if (!/\/youtubei\/v1\/search\?/.test(url) || typeof body !== "string") return net(input, init);
    // The same page asked again is the same body: the query and its filter, or the
    // token a page gave, with the same client and visitor.
    const key = url + "\n" + body;
    const kept = pages;
    let page = kept.get(key);
    if (!page) {
      page = net(input, init).then(async (response) => {
        if (!response.ok) throw response;
        return { status: response.status, statusText: response.statusText, contentType: response.headers.get("content-type"), body: await response.text() };
      });
      kept.set(key, page);
      // A failed read is not kept: asked again, it is read again.
      page.catch(() => kept.delete(key));
    }
    try {
      const { status, statusText, contentType, body: text } = await page;
      return new Response(text, { status, statusText, headers: contentType ? { "content-type": contentType } : {} });
    } catch (error) {
      // A response that is not OK goes to ytdl-core as it came, to tell what went wrong.
      if (error instanceof Response) return error;
      throw error;
    }
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    clear: () => {
      pages = new Map();
    },
  };
}
