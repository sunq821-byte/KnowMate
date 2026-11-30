import { MenuUnfoldOutlined } from '@ant-design/icons'
import { Button, Typography } from 'antd'
import { audienceLabel, defaultSkillForAudience } from '../../mock/demoData'
import { displayConversationTitle } from '../../lib/mappers'
import { usePrototype } from '../../state/PrototypeStore'

export function StudioTopBar(): React.JSX.Element {
  const {
    leftCollapsed,
    setLeftCollapsed,
    centerMode,
    currentConversation,
    effectiveAudience,
    pingOk
  } = usePrototype()

  const method = defaultSkillForAudience(effectiveAudience)
  const scopeLabelText = currentConversation?.scope.label ?? '全库'
  const audienceText = audienceLabel(effectiveAudience)
  const showLearningChrome =
    centerMode === 'chat' && (currentConversation?.messages.length ?? 0) > 0

  const modeTitle =
    centerMode === 'kb'
      ? '知识库'
      : centerMode === 'search'
        ? '搜索对话'
        : centerMode === 'quiz'
          ? '练习'
          : centerMode === 'records'
            ? '学习记录'
            : displayConversationTitle(currentConversation?.title ?? null)

  return (
    <header className="main-topbar">
      <div className="main-topbar-left">
        {leftCollapsed && (
          <Button
            type="text"
            size="small"
            icon={<MenuUnfoldOutlined />}
            onClick={() => setLeftCollapsed(false)}
          />
        )}
        <Typography.Text strong>{modeTitle}</Typography.Text>
      </div>

      <div className="main-topbar-right">
        {showLearningChrome ? (
          <Typography.Text className="main-scope" ellipsis>
            {method} / {audienceText} / {scopeLabelText}
          </Typography.Text>
        ) : centerMode === 'chat' ? (
          <Typography.Text type="secondary" className="main-scope">
            范围：{scopeLabelText} · 人群：{audienceText}
          </Typography.Text>
        ) : null}
        {pingOk === true && <span className="ping-dot" title="knowmate.ping 正常" />}
      </div>
    </header>
  )
}
