import { afterEach } from "vitest";

// Every request a test makes without a stub is recorded and fails that test,
// even when the code under test catches the rejection.
const hits: string[] = [];

globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  hits.push(url);
  throw new Error(`tests must not touch the network: ${url}`);
};

afterEach(() => {
  if (hits.length === 0) return;
  const urls = hits.splice(0);
  throw new Error(`tests must not touch the network: ${urls.join(", ")}`);
});
