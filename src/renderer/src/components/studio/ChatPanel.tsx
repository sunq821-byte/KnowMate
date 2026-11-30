import { PaperClipOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Select, Space, Typography } from 'antd'
import {
  AUDIENCE_OPTIONS,
  audienceLabel,
  defaultSkillForAudience,
  type Audience
} from '../../mock/demoData'
import { usePrototype } from '../../state/PrototypeStore'
import { BrandLogo } from '../BrandLogo'

export function ChatPanel(): React.JSX.Element {
  const {
    currentConversation,
    documents,
    effectiveAudience,
    setConversationAudience,
    setImportOpen,
    setRightCollapsed,
    setSettingsOpen,
    modelConfigured,
    chatDraft: draft,
    setChatDraft: setDraft,
    setCenterMode,
    setScopePickerOpen,
    clearScope,
    learningRequestId,
    sendLearningAsk,
    cancelLearning,
    setCiteMessageId
  } = usePrototype()

  const hasReadyDocs = documents.some(
    (d) => d.parseStatus === 'ready' || d.parseStatus === 'partial'
  )
  const messages = currentConversation?.messages ?? []
  const skill = defaultSkillForAudience(effectiveAudience)
  const isEmpty = messages.length === 0
  const generating = Boolean(learningRequestId)
  const canSend =
    modelConfigured &&
    !generating &&
    draft.trim().length > 0 &&
    Boolean(window.knowmate?.learning?.ask)

  const onDraftChange = (value: string): void => {
    setDraft(value)
    if (value.endsWith('/') || value.endsWith('+')) {
      setScopePickerOpen(true)
    }
  }

  const onSend = (): void => {
    void sendLearningAsk(draft)
  }

  const onStop = (): void => {
    void cancelLearning()
  }

  return (
    <div className="chat-panel">
      <div className="chat-skill-bar">
        <span className="skill-chip">{skill}</span>
        <Select
          size="small"
          style={{ width: 140 }}
          value={effectiveAudience}
          options={AUDIENCE_OPTIONS.map((a) => ({ value: a, label: audienceLabel(a) }))}
          onChange={(v: Audience) => setConversationAudience(v)}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          本对话可覆盖；全局默认在设置
        </Typography.Text>
        <div style={{ flex: 1 }} />
        <button type="button" className="skill-btn" disabled title="后续切片">
          费曼学习法
        </button>
        <button type="button" className="skill-btn" disabled title="后续切片">
          西蒙学习法
        </button>
        <button type="button" className="skill-btn" disabled title="本切片为直接解答">
          直接看答案
        </button>
        <button type="button" className="skill-btn" disabled title="后续切片">
          生成练习
        </button>
      </div>

      <div className="chat-messages">
        {isEmpty ? (
          <div className="chat-hero">
            <div className="hero-mark" aria-hidden>
              <BrandLogo size={48} alt="" />
            </div>
            <Typography.Title level={3} style={{ marginBottom: 8 }}>
              对着自己的教材学习
            </Typography.Title>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 20 }}>
              直接问一个知识点，或用 / 选中一章。例如：学习牛顿第二定律
            </Typography.Paragraph>
            <div className="hero-chips">
              <button
                type="button"
                className="hero-chip"
                onClick={() => setDraft('学习牛顿第二定律')}
              >
                学习牛顿第二定律
              </button>
              <button type="button" className="hero-chip" onClick={() => setScopePickerOpen(true)}>
                / 指定章节
              </button>
              <button
                type="button"
                className="hero-chip"
                onClick={() =>
                  hasReadyDocs ? setCenterMode('kb') : setImportOpen(true, 'library')
                }
              >
                {hasReadyDocs ? '打开知识库' : '导入教材'}
              </button>
            </div>
            {!hasReadyDocs && (
              <Typography.Paragraph type="secondary" style={{ marginTop: 16 }}>
                知识库还没有可学习资料。导入不是可选项。
              </Typography.Paragraph>
            )}
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`chat-row ${m.role === 'user' ? 'is-user' : 'is-assistant'}`}
            >
              <div className={`chat-avatar ${m.role === 'assistant' ? 'is-logo' : ''}`}>
                {m.role === 'user' ? '你' : <BrandLogo size={18} alt="" />}
              </div>
              <div className="chat-content">
                <Typography.Paragraph style={{ marginBottom: m.hasCite ? 8 : 0 }}>
                  {m.content || (m.status === 'streaming' ? '…' : '')}
                </Typography.Paragraph>
                {m.resultType === 'insufficient' && (
                  <Typography.Text type="warning" style={{ fontSize: 12, display: 'block' }}>
                    资料不足：未展示教材来源
                  </Typography.Text>
                )}
                {m.resultType === 'stopped' && (
                  <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                    已停止
                  </Typography.Text>
                )}
                {m.sourceDocs?.length ? (
                  <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                    资料：{m.sourceDocs.join('、')}
                    {m.retrievalExpanded ? '（已扩大一次检索范围）' : ''}
                  </Typography.Text>
                ) : null}
                {m.hasCite && (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0 }}
                    onClick={() => {
                      setCiteMessageId(m.id)
                      setRightCollapsed(false)
                    }}
                  >
                    查看来源
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="chat-composer-wrap">
        {currentConversation && (
          <div className="scope-strip">
            <span>范围：{currentConversation.scope.label}</span>
            {currentConversation.scope.kind !== 'library' && (
              <Button type="link" size="small" onClick={clearScope}>
                恢复全库
              </Button>
            )}
          </div>
        )}
        {!modelConfigured && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 8 }}
            message="还没有配置模型，暂时不能发送"
            description="输入的内容会保留。配置模型服务后即可开始学习。"
            action={
              <Button size="small" type="primary" onClick={() => setSettingsOpen(true)}>
                去设置模型
              </Button>
            }
          />
        )}
        <div className="chat-composer">
          <Input.TextArea
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder="输入问题，或键入 /、+ 指定教材与章节…"
            autoSize={{ minRows: 2, maxRows: 5 }}
            variant="borderless"
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault()
                if (canSend) onSend()
              }
            }}
          />
          <div className="chat-composer-actions">
            <Space size={4}>
              <Button
                type="text"
                size="small"
                icon={<PlusOutlined />}
                onClick={() => setScopePickerOpen(true)}
              >
                范围
              </Button>
              <Button
                type="text"
                size="small"
                icon={<PaperClipOutlined />}
                onClick={() => setImportOpen(true, 'conversation')}
              >
                本地文件
              </Button>
            </Space>
            <Space>
              <Button size="small" disabled={!generating} onClick={onStop}>
                停止
              </Button>
              <Button
                type="primary"
                size="small"
                icon={<SendOutlined />}
                disabled={!canSend}
                onClick={onSend}
              >
                发送
              </Button>
            </Space>
          </div>
        </div>
        <Typography.Paragraph type="secondary" className="composer-hint">
          New Chat 默认全库检索；有命中必须带来源并标明资料。本切片为直接解答（费曼/西蒙后续接入）。
        </Typography.Paragraph>
      </div>
    </div>
  )
}
