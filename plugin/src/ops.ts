// The Ops the plugin implements: one Discord call as the user, the client's view tree, or an eval.
// Shapes are PROTOCOL.md's; the bridge does the whitelisting.

// `phoenix` must stay in scope for the eval'd code, and the bundle itself has it only as the
// Function("phoenix", source) parameter, so pass it in rather than relying on a global.
const evaluate = new Function("phoenix", "code", "return eval(code)") as (
  phoenix: Phoenix.Api,
  code: string,
) => unknown;

function jsonSafe(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : JSON.parse(json);
  } catch {
    return String(value);
  }
}

function bodyOf(res: Phoenix.FetchResponse): unknown {
  const text = res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

type TreeNode = Pick<Phoenix.NodeInfo, "id" | "kind" | "accessibilityId" | "parent" | "children">;

function tree(from?: number | null, depth?: number): TreeNode[] {
  const root = from === undefined || from === null ? phoenix.ui.root() : from;
  // shortcut: depth defaults to 4 and caps at 10; raise both if a Tool needs the whole tree
  const max = Math.min(depth === undefined ? 4 : depth, 10);
  const nodes: TreeNode[] = [];
  const walk = (id: number, level: number) => {
    const node = phoenix.ui.node(id);
    if (!node) return;
    const { id: nodeId, kind, accessibilityId, parent, children } = node;
    nodes.push({ id: nodeId, kind, accessibilityId, parent, children });
    if (level < max) for (const child of children) walk(child, level + 1);
  };
  if (root !== null && root !== undefined) walk(root, 0);
  return nodes;
}

export async function run(op: string, args: any): Promise<unknown> {
  switch (op) {
    case "http": {
      const res = await phoenix.discord.request(args.path, { method: args.method, body: args.body });
      return { status: res.status, body: bodyOf(res) };
    }
    case "ui.find":
      return phoenix.ui.find(args.match);
    case "ui.node":
      return phoenix.ui.node(args.id);
    case "ui.tree":
      return tree(args.from, args.depth);
    case "ui.dispatch":
      return phoenix.ui.dispatch(args.node, args.event, args.payload);
    case "ui.patchProps":
      return Boolean(phoenix.ui.patchProps(args.match, args.patch));
    case "discord_eval": // PROTOCOL.md's op name; `eval` kept as the short form
    case "eval":
      return jsonSafe(await evaluate(phoenix, args.code));
  }
  throw new Error(`unknown op ${op}`);
}
