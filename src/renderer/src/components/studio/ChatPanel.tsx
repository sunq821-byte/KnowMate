import { PaperClipOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Select, Space, Typography, message } from 'antd'
import { WEB_REFERENCE_LABEL } from '../../../../shared/ipc'
import {
  AUDIENCE_OPTIONS,
  audienceLabel,
  defaultSkillModeForAudience,
  skillModeLabel,
  type Audience
} from '../../mock/demoData'
import { usePrototype } from '../../state/PrototypeStore'
import { BrandLogo } from '../BrandLogo'

const AI_EXPLAIN_TITLE = 'AI 说明，不是教材原文'
const GK_SHORTCUT = '用一般知识说说'

async function openWebRef(url: string): Promise<void> {
  const api = window.knowmate?.shell?.openExternal
  if (!api) {
    message.error('无法打开链接')
    return
  }
  const res = await api({ url })
  if (!res.ok) message.error(res.message || '无法打开链接')
}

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
    openPractice,
    setScopePickerOpen,
    clearScope,
    learningRequestId,
    sendLearningAsk,
    cancelLearning,
    setCiteMessageId,
    selectedSkillMode,
    setSelectedSkillMode
  } = usePrototype()

  const hasReadyDocs = documents.some(
    (d) => d.parseStatus === 'ready' || d.parseStatus === 'partial'
  )
  const messages = currentConversation?.messages ?? []
  const displayMode = selectedSkillMode ?? defaultSkillModeForAudience(effectiveAudience)
  const skill = skillModeLabel(displayMode)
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

  const startSkill = (mode: 'feynman' | 'simon' | 'review'): void => {
    if (mode !== 'review') setSelectedSkillMode(mode)
    else setSelectedSkillMode(null)
    const seed =
      draft.trim() ||
      (mode === 'feynman'
        ? '用费曼学习法学习当前范围'
        : mode === 'simon'
          ? '用西蒙学习法学习当前范围'
          : '复习当前知识点')
    void sendLearningAsk(seed, { learningMode: mode, skillAction: 'switch_skill' })
  }

  const onDirectAnswer = (): void => {
    const seed = draft.trim() || '直接看答案，请完整讲解并给出来源'
    void sendLearningAsk(seed, {
      learningMode: displayMode,
      skillAction: 'direct_answer'
    })
  }

  const onConfirmPoint = (): void => {
    void sendLearningAsk('这个点先到这里', {
      learningMode: 'simon',
      skillAction: 'confirm_point'
    })
  }

  const onSelfExplain = (): void => {
    const text = draft.trim()
    if (!text) {
      message.info('请先输入你要用自己的话解释的内容')
      return
    }
    void sendLearningAsk(text, {
      learningMode: 'direct',
      skillAction: 'self_explain'
    })
  }

  const openFeedbackCite = (messageId: string, chunkIds: string[]): void => {
    setCiteMessageId(messageId)
    setRightCollapsed(false)
    void chunkIds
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
        <button
          type="button"
          className={`skill-btn${displayMode === 'feynman' ? ' is-active' : ''}`}
          disabled={generating || !modelConfigured}
          onClick={() => startSkill('feynman')}
        >
          费曼学习法
        </button>
        <button
          type="button"
          className={`skill-btn${displayMode === 'simon' ? ' is-active' : ''}`}
          disabled={generating || !modelConfigured}
          onClick={() => startSkill('simon')}
        >
          西蒙学习法
        </button>
        <button
          type="button"
          className="skill-btn"
          disabled={generating || !modelConfigured}
          onClick={() => startSkill('review')}
          title="按卡壳与错题回顾；人群默认不会自动选回顾"
        >
          回顾复习
        </button>
        <button
          type="button"
          className="skill-btn"
          disabled={generating || !modelConfigured}
          onClick={onDirectAnswer}
        >
          直接看答案
        </button>
        <button
          type="button"
          className="skill-btn"
          disabled={generating || !modelConfigured}
          onClick={onSelfExplain}
          title="提交当前输入作为自述，对照教材获得反馈"
        >
          用自己的话解释
        </button>
        {displayMode === 'simon' && (
          <button
            type="button"
            className="skill-btn"
            disabled={generating || !modelConfigured}
            onClick={onConfirmPoint}
          >
            确认当前点
          </button>
        )}
        <button
          type="button"
          className="skill-btn"
          disabled={generating || !modelConfigured}
          onClick={() => openPractice(null)}
          title="根据当前范围生成教材练习"
        >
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
                {m.resultType === 'general_knowledge' ? (
                  <div className="ai-explain-block">
                    <Typography.Text strong className="ai-explain-title">
                      {AI_EXPLAIN_TITLE}
                    </Typography.Text>
                    <Typography.Paragraph style={{ marginBottom: 8, marginTop: 6 }}>
                      {m.content || (m.status === 'streaming' ? '…' : '')}
                    </Typography.Paragraph>
                    {(m.webReferences ?? []).map((w) => (
                      <div key={w.id} className="ai-explain-link">
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {w.label || WEB_REFERENCE_LABEL}
                        </Typography.Text>
                        <Button
                          type="link"
                          size="small"
                          style={{ padding: 0, height: 'auto', display: 'block' }}
                          onClick={() => void openWebRef(w.url)}
                        >
                          {w.title || w.url}
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : m.selfExplainFeedback ? (
                  <div className="self-explain-block">
                    <Typography.Paragraph style={{ marginBottom: 8 }}>
                      {m.content || (m.status === 'streaming' ? '…' : '')}
                    </Typography.Paragraph>
                    <FeedbackSection
                      title="已覆盖"
                      items={m.selfExplainFeedback.covered}
                      onOpenCite={(ids) => openFeedbackCite(m.id, ids)}
                    />
                    <FeedbackSection
                      title="可能遗漏"
                      items={m.selfExplainFeedback.missing}
                      onOpenCite={(ids) => openFeedbackCite(m.id, ids)}
                    />
                    <FeedbackSection
                      title="可能混淆"
                      items={m.selfExplainFeedback.confused}
                      onOpenCite={(ids) => openFeedbackCite(m.id, ids)}
                    />
                    <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                      {m.selfExplainFeedback.disclaimer}
                    </Typography.Text>
                    {m.selfExplainFeedback.shortInput && (
                      <Typography.Text type="warning" style={{ fontSize: 12, display: 'block' }}>
                        自述较短，对照依据不足
                      </Typography.Text>
                    )}
                  </div>
                ) : (
                  <Typography.Paragraph style={{ marginBottom: m.hasCite || m.hasWebRefs ? 8 : 0 }}>
                    {m.content || (m.status === 'streaming' ? '…' : '')}
                  </Typography.Paragraph>
                )}
                {m.resultType === 'insufficient' && (
                  <>
                    <Typography.Text type="warning" style={{ fontSize: 12, display: 'block' }}>
                      资料不足：未展示教材来源
                    </Typography.Text>
                    <Button
                      type="link"
                      size="small"
                      style={{ padding: 0 }}
                      disabled={generating}
                      onClick={() => void sendLearningAsk(GK_SHORTCUT)}
                    >
                      用一般知识说说
                    </Button>
                  </>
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
                {(m.hasCite || m.hasWebRefs) && m.resultType !== 'general_knowledge' && (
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
                {m.resultType === 'general_knowledge' && m.hasWebRefs && (
                  <Button
                    type="link"
                    size="small"
                    style={{ padding: 0 }}
                    onClick={() => {
                      setCiteMessageId(m.id)
                      setRightCollapsed(false)
                    }}
                  >
                    查看网络来源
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
          未指定方法时按人群默认（费曼/西蒙）；可点选技能、回顾复习、「直接看答案」、「用自己的话解释」或「生成练习」。
        </Typography.Paragraph>
      </div>
    </div>
  )
}

function FeedbackSection({
  title,
  items,
  onOpenCite
}: {
  title: string
  items: { text: string; citationIds: string[] }[]
  onOpenCite: (ids: string[]) => void
}): React.JSX.Element | null {
  if (!items.length) return null
  return (
    <div style={{ marginBottom: 8 }}>
      <Typography.Text strong style={{ fontSize: 13 }}>
        {title}
      </Typography.Text>
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {items.map((item, idx) => (
          <li key={`${title}-${idx}`}>
            <Typography.Text style={{ fontSize: 13 }}>{item.text}</Typography.Text>
            {item.citationIds.length > 0 && (
              <Button
                type="link"
                size="small"
                style={{ padding: '0 4px', height: 'auto' }}
                onClick={() => onOpenCite(item.citationIds)}
              >
                查看来源
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
