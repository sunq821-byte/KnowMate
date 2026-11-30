import { Button, Empty, Typography } from 'antd'
import { usePrototype } from '../../state/PrototypeStore'

export function RightCitePane(): React.JSX.Element {
  const { currentConversation, citeMessageId, setCenterMode } = usePrototype()
  const messages = currentConversation?.messages ?? []
  const target =
    (citeMessageId ? messages.find((m) => m.id === citeMessageId) : null) ??
    [...messages].reverse().find((m) => m.role === 'assistant' && m.hasCite)

  const citations = target?.citations ?? []

  if (!citations.length) {
    return (
      <div className="cite-pane">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="来源会在回答后出现在这里" />
      </div>
    )
  }

  return (
    <div className="cite-pane">
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        有命中必须带来源并标明资料。不使用「已核验的网络内容」。
      </Typography.Paragraph>
      {citations.map((c) => (
        <div key={c.id} className="cite-card">
          <Typography.Text strong>{c.docTitle}</Typography.Text>
          <div className="cite-meta">
            {c.chapterTitle}
            {c.page != null ? ` · 第 ${c.page} 页` : ''}
          </div>
          <Typography.Paragraph style={{ marginTop: 8, marginBottom: 8 }}>
            {c.snippet}
          </Typography.Paragraph>
          <Button
            type="link"
            size="small"
            style={{ padding: 0 }}
            onClick={() => setCenterMode('kb')}
          >
            在知识库中定位
          </Button>
        </div>
      ))}
    </div>
  )
}
