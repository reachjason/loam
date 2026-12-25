import type { Book } from "epubjs";

type Archive = { handleResponse: (r: unknown, type?: string) => unknown };

/**
 * Some EPUBs (older Calibre splits) name chapters without an extension, e.g. ".html_split_003".
 * epub.js picks the parser from the extension, so those come back as raw text and render blank.
 * Parse such files as pages when their content says they are.
 */
export function readExtensionlessPages(book: Book) {
  const archive = (book as unknown as { archive?: Archive }).archive;
  if (!archive) return;
  const handle = archive.handleResponse.bind(archive);
  archive.handleResponse = (r, type) => {
    if (!type && typeof r === "string") {
      const head = r.slice(0, 1024);
      if (/^\s*<\?xml|xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/i.test(head)) type = "xhtml";
      else if (/^\s*(<!DOCTYPE html|<html)/i.test(head)) type = "html";
    }
    return handle(r, type);
  };
}
