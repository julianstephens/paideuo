import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { routeRead } from "../../lib/api/routeRead.ts";

test("bounded display requests survive remount, reuse fresh results and refetch on invalidation", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  let reads = 0;
  let resolve;
  const pending = new Promise((done) => (resolve = done));
  const key = ["programs", "owner-a", "list"];
  const options = {
    queryKey: key,
    ...routeRead(() => (++reads === 1 ? pending : Promise.resolve(["updated"]))),
  };
  const observer = new QueryObserver(client, options);
  let unsubscribe = observer.subscribe(() => {});
  try {
    unsubscribe();
    unsubscribe = observer.subscribe(() => {});
    assert.equal(reads, 1);
    const fetched = client.fetchQuery(options);
    resolve(["first"]);
    assert.deepEqual(await fetched, ["first"]);
    unsubscribe();
    unsubscribe = observer.subscribe(() => {});
    assert.equal(reads, 1);
    await client.invalidateQueries({ queryKey: ["programs", "owner-a"] });
    assert.equal(reads, 2);
    assert.deepEqual(client.getQueryData(key), ["updated"]);
    assert.equal(client.getQueryData(["programs", "owner-b", "list"]), undefined);
  } finally {
    unsubscribe();
    client.clear();
  }
});
