import { Button, Space, Typography, message } from 'antd'
import { useCallback, useEffect, useState } from 'react'
import type { NeedReviewItemDto, PracticeSetDto } from '../../../../shared/ipc'
import { DEMO_RECORDS } from '../../mock/demoData'
import { usePrototype } from '../../state/PrototypeStore'
import { ChatPanel } from './ChatPanel'
import { KnowledgeBasePane } from './KnowledgeBasePane'
import { QuizPanel } from './QuizPanel'
import { SearchPane } from './SearchPane'

export function CenterPane(): React.JSX.Element {
  const { centerMode } = usePrototype()

  return (
    <div className="center-pane">
      <div className="center-body">
        {centerMode === 'chat' && <ChatPanel />}
        {centerMode === 'kb' && <KnowledgeBasePane />}
        {centerMode === 'search' && <SearchPane />}
        {centerMode === 'quiz' && <QuizPanel />}
        {centerMode === 'records' && <RecordsPane />}
      </div>
    </div>
  )
}

function RecordsPane(): React.JSX.Element {
  const { openPractice, startNeedReview, modelConfigured } = usePrototype()
  const chats = DEMO_RECORDS.filter((r) => r.kind === '对话')
  const [quizzes, setQuizzes] = useState<PracticeSetDto[]>([])
  const [needReview, setNeedReview] = useState<NeedReviewItemDto[]>([])
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const nr = window.knowmate?.needReview?.list
      if (nr) {
        const res = await nr()
        if (res.ok) setNeedReview(res.data.items)
        else message.error(res.message)
      } else {
        setNeedReview([])
      }
      const pl = window.knowmate?.practice?.list
      if (pl) {
        const res = await pl({ limit: 30 })
        if (res.ok) setQuizzes(res.data.sets)
      } else {
        setQuizzes([])
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void refresh()
    }, 0)
    return () => window.clearTimeout(handle)
  }, [refresh])

  const onRemove = async (id: string): Promise<void> => {
    const api = window.knowmate?.needReview?.remove
    if (!api) return
    const res = await api({ id })
    if (!res.ok) {
      message.error(res.message)
      return
    }
    setNeedReview((prev) => prev.filter((i) => i.id !== id))
  }

  return (
    <div className="records-pane">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        学习记录与回顾
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        不设计总览仪表盘，不放置学习天数、连续打卡和积分。
      </Typography.Paragraph>
      <Section title="对话" empty="还没有对话" items={chats} />
      <div className="record-section">
        <Typography.Text strong>练习</Typography.Text>
        {!quizzes.length ? (
          <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
            还没有练习
          </Typography.Paragraph>
        ) : (
          <Space direction="vertical" style={{ width: '100%', marginTop: 8 }}>
            {quizzes.map((item) => (
              <div key={item.id} className="record-row">
                <div>
                  <Typography.Text>
                    {item.documentFileName || '练习'} · {item.actualCount}/{item.requestedCount} 题
                  </Typography.Text>
                  <br />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {item.status} · {item.updatedAt.slice(0, 19).replace('T', ' ')}
                  </Typography.Text>
                </div>
                <Button size="small" type="text" onClick={() => openPractice(item.id)}>
                  打开
                </Button>
              </div>
            ))}
          </Space>
        )}
      </div>
      <div className="record-section">
        <Typography.Text strong>需要再看</Typography.Text>
        {loading ? (
          <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
            加载中…
          </Typography.Paragraph>
        ) : !needReview.length ? (
          <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
            还没有需要再看的点
          </Typography.Paragraph>
        ) : (
          <Space direction="vertical" style={{ width: '100%', marginTop: 8 }}>
            {needReview.map((item) => (
              <div key={item.id} className="record-row">
                <div>
                  <Typography.Text>{item.knowledgePoint}</Typography.Text>
                  <br />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {item.note ? `${item.note} · ` : ''}
                    次数 {item.hitCount} · {item.lastAt.slice(0, 19).replace('T', ' ')}
                  </Typography.Text>
                </div>
                <Space>
                  <Button
                    size="small"
                    type="text"
                    disabled={!modelConfigured}
                    onClick={() => void startNeedReview(item.id)}
                  >
                    回顾这个知识点
                  </Button>
                  <Button size="small" type="text" onClick={() => void onRemove(item.id)}>
                    移除
                  </Button>
                </Space>
              </div>
            ))}
          </Space>
        )}
      </div>
    </div>
  )
}

function Section({
  title,
  empty,
  items
}: {
  title: string
  empty: string
  items: typeof DEMO_RECORDS
}): React.JSX.Element {
  return (
    <div className="record-section">
      <Typography.Text strong>{title}</Typography.Text>
      {!items.length ? (
        <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
          {empty}
        </Typography.Paragraph>
      ) : (
        <Space direction="vertical" style={{ width: '100%', marginTop: 8 }}>
          {items.map((item) => (
            <div key={item.id} className="record-row">
              <div>
                <Typography.Text>{item.title}</Typography.Text>
                <br />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {item.updatedAt}
                </Typography.Text>
              </div>
              <Button size="small" type="text" disabled>
                打开
              </Button>
            </div>
          ))}
        </Space>
      )}
    </div>
  )
}
