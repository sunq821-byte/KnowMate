import { Alert, Button, Input, Radio, Select, Space, Typography, message } from 'antd'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  PracticeCount,
  PracticeQuestionDto,
  PracticeSetDto
} from '../../../../shared/ipc'
import { PRACTICE_SOURCE_LABEL } from '../../../../shared/ipc'
import { usePrototype } from '../../state/PrototypeStore'

type Phase = 'setup' | 'answering' | 'done' | 'failed'

export function QuizPanel(): React.JSX.Element {
  const {
    currentConversation,
    modelConfigured,
    setSettingsOpen,
    setCenterMode,
    activePracticeSetId,
    setActivePracticeSetId,
    chatDraft,
    sendLearningAsk
  } = usePrototype()

  const [count, setCount] = useState<PracticeCount>(5)
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [setDto, setSetDto] = useState<PracticeSetDto | null>(null)
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [shortText, setShortText] = useState('')
  const [sourceOpenId, setSourceOpenId] = useState<string | null>(null)

  const loadSet = useCallback(async (setId: string) => {
    const api = window.knowmate?.practice?.get
    if (!api) return
    const res = await api({ setId })
    if (!res.ok) {
      message.error(res.message)
      return
    }
    setSetDto(res.data.set)
    setActivePracticeSetId(res.data.set.id)
  }, [setActivePracticeSetId])

  useEffect(() => {
    if (!activePracticeSetId) return
    if (setDto?.id === activePracticeSetId) return
    const handle = window.setTimeout(() => {
      void loadSet(activePracticeSetId)
    }, 0)
    return () => window.clearTimeout(handle)
  }, [activePracticeSetId, loadSet, setDto?.id])

  const effectiveSet =
    activePracticeSetId && setDto?.id === activePracticeSetId ? setDto : null

  const shown = useMemo(
    () => (effectiveSet?.questions ?? []).filter((q) => q.checkStatus === 'shown'),
    [effectiveSet]
  )

  const currentIndex = useMemo(() => {
    const idx = shown.findIndex((q) => !q.attempt)
    return idx
  }, [shown])

  const currentQ: PracticeQuestionDto | null =
    currentIndex >= 0 ? shown[currentIndex]! : shown.length ? shown[shown.length - 1]! : null

  const phase: Phase = useMemo(() => {
    if (!effectiveSet) return 'setup'
    if (effectiveSet.status === 'failed' || effectiveSet.actualCount === 0) return 'failed'
    if (
      effectiveSet.status === 'completed' ||
      (shown.length > 0 && shown.every((q) => q.attempt))
    ) {
      return 'done'
    }
    if (
      effectiveSet.status === 'ready' ||
      effectiveSet.status === 'in_progress' ||
      effectiveSet.status === 'abandoned'
    ) {
      return 'answering'
    }
    return 'setup'
  }, [effectiveSet, shown])

  const onGenerate = async (): Promise<void> => {
    if (!currentConversation) {
      message.info('请先打开或新建一个对话')
      return
    }
    const api = window.knowmate?.practice?.generate
    if (!api) {
      message.error('练习接口不可用')
      return
    }
    if (!modelConfigured) {
      setSettingsOpen(true)
      return
    }
    setLoading(true)
    try {
      const kp = chatDraft.trim() || currentConversation.title || undefined
      const res = await api({
        conversationId: currentConversation.id,
        count,
        knowledgePoint: kp
      })
      if (!res.ok) {
        message.error(res.message)
        return
      }
      setSetDto(res.data.set)
      setActivePracticeSetId(res.data.set.id)
      setSelectedIndex(null)
      setShortText('')
      setSourceOpenId(null)
    } finally {
      setLoading(false)
    }
  }

  const onSubmit = async (): Promise<void> => {
    if (!currentQ || currentQ.attempt) return
    const api = window.knowmate?.practice?.submitAnswer
    if (!api) return
    setSubmitting(true)
    try {
      const answer =
        currentQ.type === 'single'
          ? { selectedIndex: selectedIndex ?? -1 }
          : { text: shortText }
      if (currentQ.type === 'single' && (selectedIndex == null || selectedIndex < 0)) {
        message.info('请先选择一个选项')
        return
      }
      if (currentQ.type === 'short' && !shortText.trim()) {
        message.info('请先填写简答')
        return
      }
      const res = await api({ questionId: currentQ.id, answer })
      if (!res.ok) {
        message.error(res.message)
        return
      }
      setSetDto(res.data.set)
      setSelectedIndex(null)
      setShortText('')
    } finally {
      setSubmitting(false)
    }
  }

  const onNext = (): void => {
    setSelectedIndex(null)
    setShortText('')
    setSourceOpenId(null)
    // setDto 已含下一题未作答状态；phase 会切到下一题或 done
    setSetDto((prev) => (prev ? { ...prev } : prev))
  }

  const onExit = (): void => {
    setCenterMode('chat')
  }

  const onRetryGenerate = (): void => {
    setSetDto(null)
    setActivePracticeSetId(null)
  }

  const relearn = (q: PracticeQuestionDto): void => {
    const kp = q.knowledgePoint || q.stem.slice(0, 40)
    void sendLearningAsk(`复习${kp}`, {
      learningMode: 'review',
      skillAction: 'switch_skill',
      knowledgePoint: kp,
      documentId: q.documentId
    })
  }

  if (phase === 'setup') {
    return (
      <div className="quiz-panel" style={{ padding: 24, maxWidth: 640 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          生成练习
        </Typography.Title>
        <Typography.Paragraph type="secondary">
          正在根据当前范围出题。一套题只对应一本教材；全库时会自动选命中最多的那本。
        </Typography.Paragraph>
        {!modelConfigured && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="还没有配置模型，暂时不能出题"
            action={
              <Button size="small" type="primary" onClick={() => setSettingsOpen(true)}>
                去设置
              </Button>
            }
          />
        )}
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <div>
            <Typography.Text>题量</Typography.Text>
            <Select
              style={{ width: 120, marginLeft: 12 }}
              value={count}
              options={[
                { value: 3, label: '3 题' },
                { value: 5, label: '5 题' },
                { value: 8, label: '8 题' }
              ]}
              onChange={(v: PracticeCount) => setCount(v)}
            />
          </div>
          <Space>
            <Button type="primary" loading={loading} disabled={!modelConfigured} onClick={() => void onGenerate()}>
              开始出题
            </Button>
            <Button onClick={onExit}>返回对话</Button>
          </Space>
        </Space>
      </div>
    )
  }

  if (phase === 'failed' && effectiveSet) {
    return (
      <div className="quiz-panel" style={{ padding: 24, maxWidth: 640 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          无法进入作答
        </Typography.Title>
        <Typography.Paragraph>
          {effectiveSet.failReason || effectiveSet.countNote || '没有可展示的题目'}
        </Typography.Paragraph>
        <Space>
          <Button type="primary" onClick={onRetryGenerate}>
            重试
          </Button>
          <Button onClick={onExit}>返回对话</Button>
        </Space>
      </div>
    )
  }

  if (phase === 'done' && effectiveSet) {
    const singles = shown.filter((q) => q.type === 'single')
    const correct = singles.filter((q) => q.attempt?.result === 'correct').length
    const wrong = singles.filter((q) => q.attempt?.result === 'wrong')
    const wrongKps = [
      ...new Set(
        wrong
          .map((q) => q.knowledgePoint || q.stem.slice(0, 40))
          .filter(Boolean)
      )
    ]
    return (
      <div className="quiz-panel" style={{ padding: 24, maxWidth: 640 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          本次练习结果
        </Typography.Title>
        <Typography.Paragraph type="secondary">这些结果只代表这一次</Typography.Paragraph>
        <Typography.Paragraph>
          完成题数：{shown.filter((q) => q.attempt).length} / {shown.length}
        </Typography.Paragraph>
        <Typography.Paragraph>
          单选答对：{correct}；答错：{wrong.length}
        </Typography.Paragraph>
        {wrongKps.length > 0 && (
          <>
            <Typography.Text strong>答错知识点</Typography.Text>
            <ul>
              {wrongKps.map((k) => (
                <li key={k}>
                  {k}{' '}
                  <Button
                    type="link"
                    size="small"
                    onClick={() => {
                      const q = wrong.find(
                        (x) => (x.knowledgePoint || x.stem.slice(0, 40)) === k
                      )
                      if (q) relearn(q)
                    }}
                  >
                    回到章节再学
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        <Space>
          <Button type="primary" onClick={onExit}>
            回到对话
          </Button>
          <Button
            onClick={() => {
              onRetryGenerate()
            }}
          >
            再练一组
          </Button>
        </Space>
      </div>
    )
  }

  if (!currentQ || !effectiveSet) {
    return (
      <div className="quiz-panel" style={{ padding: 24 }}>
        <Typography.Paragraph type="secondary">加载练习…</Typography.Paragraph>
      </div>
    )
  }

  const progressLabel = `${Math.min(currentIndex >= 0 ? currentIndex + 1 : shown.length, shown.length)} / ${shown.length}`
  const locked = Boolean(currentQ.attempt)
  const showingFeedback = locked

  return (
    <div className="quiz-panel" style={{ padding: 24, maxWidth: 720 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
        <Typography.Text type="secondary">
          {effectiveSet.documentFileName ? `本次按《${effectiveSet.documentFileName}》出题` : '练习'}
          {effectiveSet.countNote ? ` · ${effectiveSet.countNote}` : ''}
        </Typography.Text>
        <Typography.Text>{progressLabel}</Typography.Text>
      </div>

      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {PRACTICE_SOURCE_LABEL}
      </Typography.Text>
      <Typography.Title level={4} style={{ marginTop: 8 }}>
        {currentQ.stem}
      </Typography.Title>

      {currentQ.type === 'single' && currentQ.options && (
        <Radio.Group
          disabled={locked || submitting}
          value={
            locked && currentQ.attempt && 'selectedIndex' in currentQ.attempt.answer
              ? currentQ.attempt.answer.selectedIndex
              : selectedIndex
          }
          onChange={(e) => setSelectedIndex(e.target.value)}
          style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          {currentQ.options.map((opt, i) => (
            <Radio key={i} value={i}>
              {opt}
            </Radio>
          ))}
        </Radio.Group>
      )}

      {currentQ.type === 'short' && (
        <Input.TextArea
          disabled={locked || submitting}
          value={
            locked && currentQ.attempt && 'text' in currentQ.attempt.answer
              ? currentQ.attempt.answer.text
              : shortText
          }
          onChange={(e) => setShortText(e.target.value)}
          rows={4}
          placeholder="用自己的话作答"
        />
      )}

      {showingFeedback && currentQ.attempt && (
        <div style={{ marginTop: 16 }}>
          {currentQ.type === 'single' && currentQ.attempt.result === 'correct' && (
            <Alert type="success" showIcon message="这道题答对了" />
          )}
          {currentQ.type === 'single' && currentQ.attempt.result === 'wrong' && (
            <Alert
              type="error"
              showIcon
              message="这道题答错了"
              description={
                currentQ.explanation ||
                (currentQ.correctIndex != null && currentQ.options
                  ? `正确项：${currentQ.options[currentQ.correctIndex]}`
                  : undefined)
              }
            />
          )}
          {currentQ.type === 'short' && (
            <div>
              <Alert type="info" showIcon message="已收到反馈" style={{ marginBottom: 8 }} />
              {currentQ.attempt.feedback ? (
                <>
                  <FeedbackBits title="已覆盖" items={currentQ.attempt.feedback.covered} />
                  <FeedbackBits title="可能遗漏" items={currentQ.attempt.feedback.missing} />
                  <FeedbackBits title="可能混淆" items={currentQ.attempt.feedback.confused} />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {currentQ.attempt.feedback.disclaimer}
                  </Typography.Text>
                </>
              ) : (
                <Typography.Text type="secondary">
                  对照反馈暂时不可用，你的答案已保存，可稍后重试或继续下一题。
                </Typography.Text>
              )}
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <Button type="link" style={{ padding: 0 }} onClick={() => setSourceOpenId(currentQ.id)}>
              查看来源
            </Button>
            {currentQ.attempt.result === 'wrong' && (
              <Button type="link" onClick={() => relearn(currentQ)}>
                回顾这个知识点
              </Button>
            )}
          </div>
          {sourceOpenId === currentQ.id && (
            <div className="cite-card" style={{ marginTop: 8, padding: 12, background: 'rgba(0,0,0,0.03)' }}>
              <Typography.Text strong>{currentQ.fileName}</Typography.Text>
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {currentQ.chapterTitle || '章节未定位'}
                  {currentQ.pageStart != null ? ` · 第 ${currentQ.pageStart} 页` : ' · 未能定位页码'}
                </Typography.Text>
              </div>
              <Button
                type="link"
                size="small"
                style={{ padding: 0 }}
                onClick={() => setCenterMode('kb')}
              >
                在知识库中定位
              </Button>
            </div>
          )}
        </div>
      )}

      <Space style={{ marginTop: 24 }}>
        {!locked && (
          <Button type="primary" loading={submitting} onClick={() => void onSubmit()}>
            提交
          </Button>
        )}
        {locked && currentIndex >= 0 && currentIndex < shown.length - 1 && (
          <Button type="primary" onClick={onNext}>
            下一题
          </Button>
        )}
        {locked && (currentIndex < 0 || currentIndex >= shown.length - 1) && (
          <Button type="primary" onClick={onNext}>
            查看本次结果
          </Button>
        )}
        <Button
          onClick={() => {
            void window.knowmate?.practice?.abandon?.({ setId: effectiveSet.id })
            onExit()
          }}
        >
          退出练习
        </Button>
      </Space>
    </div>
  )
}

function FeedbackBits({
  title,
  items
}: {
  title: string
  items: { text: string }[]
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
          </li>
        ))}
      </ul>
    </div>
  )
}
