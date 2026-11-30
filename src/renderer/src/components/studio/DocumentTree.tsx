import { Tree, Typography } from 'antd'
import type { DataNode } from 'antd/es/tree'
import type { DocumentItem } from '../../mock/demoData'

function chapterTitle(title: string, sourceType?: string): string {
  if (sourceType === 'inferred') return `${title}（推断）`
  return title
}

function toTreeData(doc: DocumentItem): DataNode[] {
  const walk = (nodes: DocumentItem['chapters']): DataNode[] =>
    nodes.map((n) => ({
      key: n.id,
      title: chapterTitle(n.title, n.sourceType),
      children: n.children?.length ? walk(n.children) : undefined
    }))
  return walk(doc.chapters)
}

export function DocumentTree({
  doc,
  onSelectChapter
}: {
  doc: DocumentItem
  onSelectChapter?: (chapterId: string) => void
}): React.JSX.Element {
  if (
    doc.parseStatus === 'parsing' ||
    doc.parseStatus === 'queued' ||
    doc.parseStatus === 'indexing'
  ) {
    const progress =
      doc.parseProgress && doc.parseProgress.total > 0
        ? `（${doc.parseProgress.done}/${doc.parseProgress.total}）`
        : ''
    return (
      <Typography.Text type="secondary">
        {doc.parseStatus === 'indexing' ? '正在整理章节…' : `解析中${progress}…章节稍后出现`}
      </Typography.Text>
    )
  }
  if (doc.parseStatus === 'failed' || doc.parseStatus === 'index_failed') {
    return <Typography.Text type="danger">解析失败，无法展示章节</Typography.Text>
  }
  if (doc.parseStatus === 'no_text') {
    return (
      <Typography.Text type="secondary">无法提取文字，没有章节可学。首版不做 OCR。</Typography.Text>
    )
  }
  if (doc.parseStatus === 'cancelled' || doc.parseStatus === 'interrupted') {
    return <Typography.Text type="secondary">解析未完成，暂无章节</Typography.Text>
  }
  if (!doc.chapters.length) {
    return <Typography.Text type="secondary">暂无章节</Typography.Text>
  }

  const hasInferred = doc.chapters.some(
    (c) => c.sourceType === 'inferred' || c.children?.some((x) => x.sourceType === 'inferred')
  )

  return (
    <>
      {hasInferred && (
        <Typography.Paragraph type="warning" style={{ marginBottom: 8 }}>
          推断目录，可能不准确
        </Typography.Paragraph>
      )}
      {doc.chapters.some((c) => c.sourceType === 'full') && (
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          未能识别目录，已生成全文节点
        </Typography.Paragraph>
      )}
      <Tree
        blockNode
        showLine={false}
        treeData={toTreeData(doc)}
        defaultExpandAll
        onSelect={(keys) => {
          const chapterId = String(keys[0] ?? '')
          if (chapterId && onSelectChapter) onSelectChapter(chapterId)
        }}
      />
    </>
  )
}
