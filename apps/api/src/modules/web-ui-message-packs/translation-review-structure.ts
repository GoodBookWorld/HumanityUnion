import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";

import { isWebUiLeafStructurallyReusable } from "./web-ui-leaf-reuse.js";

function icuSignature(elements: MessageFormatElement[]): string {
  const signature = new Set<string>();
  const visit = (nodes: MessageFormatElement[]) => {
    for (const node of nodes) {
      switch (node.type) {
        case TYPE.literal:
        case TYPE.pound:
          break;
        case TYPE.tag:
          signature.add(JSON.stringify([node.type, node.value]));
          visit(node.children);
          break;
        case TYPE.select:
        case TYPE.plural: {
          // Categories can legitimately differ across locales, but explicit number
          // matches, selects, offsets and ordinal/cardinal semantics cannot.
          const selectors = Object.keys(node.options).sort();
          signature.add(
            JSON.stringify(
              node.type === TYPE.select
                ? [node.type, node.value, selectors]
                : [
                    node.type,
                    node.value,
                    node.pluralType,
                    node.offset,
                    selectors.filter((key) => key.startsWith("=")),
                  ],
            ),
          );
          for (const option of Object.values(node.options)) visit(option.value);
          break;
        }
        default:
          signature.add(JSON.stringify([node.type, node.value]));
      }
    }
  };
  visit(elements);
  return JSON.stringify([...signature].sort());
}

export function hasCompatibleReviewStructure(source: string, target: string): boolean {
  if (!target.trim() || !isWebUiLeafStructurallyReusable(source, target)) return false;
  try {
    return icuSignature(parse(source)) === icuSignature(parse(target));
  } catch {
    return false;
  }
}
