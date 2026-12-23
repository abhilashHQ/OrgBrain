import { DocBody } from "@web/components/ob/doc-body"

import type { DocId } from "~/lib/demo"
import docs from "~/lib/demo-docs.json"

export function DemoDoc({ id }: { id: DocId }) {
  return <DocBody doc={docs[id]} />
}
