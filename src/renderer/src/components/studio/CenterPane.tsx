import { Button, Empty, Space, Typography } from 'antd'
import { DEMO_RECORDS } from '../../mock/demoData'
import { usePrototype } from '../../state/PrototypeStore'
import { ChatPanel } from './ChatPanel'
import { KnowledgeBasePane } from './KnowledgeBasePane'
import { SearchPane } from './SearchPane'

export function CenterPane(): React.JSX.Element {
  const { centerMode } = usePrototype()

  return (
    <div className="center-pane">
      <div className="center-body">
        {centerMode === 'chat' && <ChatPanel />}
        {centerMode === 'kb' && <KnowledgeBasePane />}
        {centerMode === 'search' && <SearchPane />}
        {centerMode === 'quiz' && <QuizPlaceholder />}
        {centerMode === 'records' && <RecordsPlaceholder />}
      </div>
    </div>
  )
}

function QuizPlaceholder(): React.JSX.Element {
  return (
    <div className="center-empty">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        练习
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        原型占位。正式实现按当前明确教材或章节出题；结束页不用「成绩单」。
      </Typography.Paragraph>
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description="没有知识点时，请先说出要练的知识点"
      />
    </div>
  )
}

function RecordsPlaceholder(): React.JSX.Element {
  const chats = DEMO_RECORDS.filter((r) => r.kind === '对话')
  const quizzes = DEMO_RECORDS.filter((r) => r.kind === '练习')
  const revisit = DEMO_RECORDS.filter((r) => r.kind === '需要再看')

  return (
    <div className="records-pane">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        学习记录与回顾
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        不设计总览仪表盘，不放置学习天数、连续打卡和积分。
      </Typography.Paragraph>
      <Section title="对话" empty="还没有对话" items={chats} />
      <Section title="练习" empty="还没有练习" items={quizzes} />
      <Section title="需要再看" empty="还没有需要再看的点" items={revisit} />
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
