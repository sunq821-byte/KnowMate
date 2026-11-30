import { Button, Input, List, Space, Tag, Typography, message } from 'antd'
import { useState } from 'react'
import type { RetrievalHitDto } from '../../../../shared/ipc'
import { usePrototype } from '../../state/PrototypeStore'

/** 切片 5 极简召回调试：不接学习聊天 */
export function RetrievalDebugPanel(): React.JSX.Element {
  const { currentConversation } = usePrototype()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<RetrievalHitDto[]>([])
  const [expansionNote, setExpansionNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [integrity, setIntegrity] = useState<string>('')

  const runSearch = async (): Promise<void> => {
    const api = window.knowmate
    if (!api?.retrieval?.search) {
      message.error('检索接口不可用')
      return
    }
    setBusy(true)
    try {
      const raw = currentConversation?.scope
      const scope =
        !raw || raw.kind === 'library'
          ? { kind: 'library' as const }
          : raw.kind === 'documents'
            ? { kind: 'documents' as const, documentIds: raw.documentIds }
            : { kind: 'chapters' as const, items: raw.items }
      const result = await api.retrieval.search({ query, scope })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      setHits(result.data.hits)
      setExpansionNote(
        result.data.expanded ? (result.data.expansionNote ?? '已扩大检索范围') : null
      )
      if (!result.data.hits.length) message.info('无命中')
      else if (result.data.expanded) message.info(result.data.expansionNote ?? '检索已扩大一次')
    } finally {
      setBusy(false)
    }
  }

  const runIntegrity = async (): Promise<void> => {
    const api = window.knowmate
    if (!api?.retrieval?.integrityCheck) return
    const result = await api.retrieval.integrityCheck()
    if (!result.ok) {
      message.error(result.message)
      return
    }
    const d = result.data
    setIntegrity(
      `${d.ok ? '一致' : '不一致'} · published+active=${d.publishedActiveCount} · fts=${d.ftsCount}` +
        (d.missingInFts.length ? ` · 缺FTS ${d.missingInFts.length}` : '') +
        (d.extraInFts.length ? ` · 多FTS ${d.extraInFts.length}` : '')
    )
  }

  return (
    <div style={{ marginTop: 24, paddingTop: 16, borderTop: '1px solid #f0f0f0' }}>
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        检索自检（切片 5）
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        按当前对话范围召回；最多 6 条。范围：
        {currentConversation?.scope.label ?? '全库'}
      </Typography.Paragraph>
      <Space.Compact style={{ width: '100%', marginBottom: 8 }}>
        <Input
          placeholder="输入教材中的短句或关键词…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onPressEnter={() => void runSearch()}
        />
        <Button type="primary" loading={busy} onClick={() => void runSearch()}>
          检索
        </Button>
      </Space.Compact>
      <Space style={{ marginBottom: 8 }}>
        <Button size="small" onClick={() => void runIntegrity()}>
          FTS 集合自检
        </Button>
        {integrity && (
          <Tag color={integrity.startsWith('一致') ? 'success' : 'error'}>{integrity}</Tag>
        )}
        {expansionNote && <Tag color="processing">{expansionNote}</Tag>}
      </Space>
      <List
        size="small"
        dataSource={hits}
        locale={{ emptyText: '暂无结果' }}
        renderItem={(h) => (
          <List.Item>
            <Space direction="vertical" size={0} style={{ width: '100%' }}>
              <Typography.Text strong>
                {h.fileName}
                {h.pageStart != null ? ` · p.${h.pageStart}` : ''}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {h.text.slice(0, 160)}
                {h.text.length > 160 ? '…' : ''}
              </Typography.Text>
            </Space>
          </List.Item>
        )}
      />
    </div>
  )
}
