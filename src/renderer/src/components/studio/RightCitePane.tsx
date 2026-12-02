import { Button, Empty, Typography, message } from 'antd'
import { WEB_REFERENCE_LABEL } from '../../../../shared/ipc'
import { usePrototype } from '../../state/PrototypeStore'

async function openWebRef(url: string): Promise<void> {
  const api = window.knowmate?.shell?.openExternal
  if (!api) {
    message.error('无法打开链接')
    return
  }
  const res = await api({ url })
  if (!res.ok) message.error(res.message || '无法打开链接')
}

export function RightCitePane(): React.JSX.Element {
  const { currentConversation, citeMessageId, setCenterMode } = usePrototype()
  const messages = currentConversation?.messages ?? []
  const target =
    (citeMessageId ? messages.find((m) => m.id === citeMessageId) : null) ??
    [...messages]
      .reverse()
      .find((m) => m.role === 'assistant' && (m.hasCite || m.hasWebRefs))

  const citations = target?.citations ?? []
  const webRefs = target?.webReferences ?? []

  if (!citations.length && !webRefs.length) {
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
      {webRefs.length > 0 && (
        <>
          <Typography.Text strong style={{ display: 'block', margin: '12px 0 8px' }}>
            网络来源
          </Typography.Text>
          {webRefs.map((w) => (
            <div key={w.id} className="cite-card">
              <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                {w.label || WEB_REFERENCE_LABEL}
              </Typography.Text>
              <Button
                type="link"
                size="small"
                style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'left' }}
                onClick={() => void openWebRef(w.url)}
              >
                {w.title || w.url}
              </Button>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
