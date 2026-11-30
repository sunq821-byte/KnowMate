import { FolderOpenOutlined } from '@ant-design/icons'
import { Button, Modal, Tree, Typography } from 'antd'
import type { DataNode } from 'antd/es/tree'
import type { DocumentItem } from '../mock/demoData'
import { usePrototype } from '../state/PrototypeStore'

function toTree(docs: DocumentItem[]): DataNode[] {
  return docs
    .filter((d) => d.parseStatus === 'ready' || d.parseStatus === 'partial' || (d.activeGeneration ?? 0) > 0)
    .map((doc) => ({
      key: `doc:${doc.id}`,
      title: doc.title,
      children: walk(doc.id, doc.chapters)
    }))
}

function walk(docId: string, nodes: DocumentItem['chapters']): DataNode[] {
  return nodes.map((n) => ({
    key: `ch:${docId}:${n.id}`,
    title: n.title,
    children: n.children ? walk(docId, n.children) : undefined
  }))
}

export function ScopePickerModal(): React.JSX.Element {
  const {
    scopePickerOpen,
    setScopePickerOpen,
    documents,
    setScopeFromKb,
    setImportOpen,
    clearScope
  } = usePrototype()

  return (
    <Modal
      title="指定学习范围"
      open={scopePickerOpen}
      onCancel={() => setScopePickerOpen(false)}
      footer={null}
      width={480}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        用 / 或 + 选择知识库中的教材或章节；也可从本地目录选择 PDF（默认入库并设为当前范围）。
      </Typography.Paragraph>

      <Button
        block
        icon={<FolderOpenOutlined />}
        style={{ marginBottom: 12 }}
        onClick={() => {
          setScopePickerOpen(false)
          setImportOpen(true, 'conversation')
        }}
      >
        从本地目录选择…
      </Button>

      <Button type="link" style={{ paddingLeft: 0, marginBottom: 8 }} onClick={clearScope}>
        清除范围，恢复全库检索
      </Button>

      <Tree
        treeData={toTree(documents)}
        defaultExpandAll
        onSelect={(keys) => {
          const key = String(keys[0] ?? '')
          if (key.startsWith('doc:')) {
            setScopeFromKb(key.slice(4))
          } else if (key.startsWith('ch:')) {
            const [, docId, chapterId] = key.split(':')
            if (docId && chapterId) setScopeFromKb(docId, chapterId)
          }
        }}
      />
    </Modal>
  )
}
