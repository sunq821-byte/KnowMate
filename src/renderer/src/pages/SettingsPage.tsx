import {
  ArrowLeftOutlined,
  DeleteOutlined,
  SearchOutlined,
  SecurityScanOutlined,
  TeamOutlined,
  ApiOutlined
} from '@ant-design/icons'
import { Alert, Button, Modal, Radio, Typography, message } from 'antd'
import { useMemo, useState } from 'react'
import { AUDIENCE_OPTIONS, audienceLabel, type Audience } from '../mock/demoData'
import { usePrototype } from '../state/PrototypeStore'
import { ModelSection } from './ModelSection'

type SettingsSection = 'model' | 'audience' | 'privacy' | 'data'

const SECTIONS: {
  key: SettingsSection
  label: string
  icon: React.ReactNode
}[] = [
  { key: 'model', label: '模型服务', icon: <ApiOutlined /> },
  { key: 'audience', label: '学习人群', icon: <TeamOutlined /> },
  { key: 'privacy', label: '隐私说明', icon: <SecurityScanOutlined /> },
  { key: 'data', label: '数据删除', icon: <DeleteOutlined /> }
]

export function SettingsPage(): React.JSX.Element {
  const { setSettingsOpen, defaultAudience, setDefaultAudience } = usePrototype()
  const [section, setSection] = useState<SettingsSection>('model')
  const [query, setQuery] = useState('')

  const visibleSections = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return SECTIONS
    return SECTIONS.filter((s) => s.label.toLowerCase().includes(q))
  }, [query])

  return (
    <div className="settings-page">
      <aside className="settings-nav">
        <button type="button" className="settings-back" onClick={() => setSettingsOpen(false)}>
          <ArrowLeftOutlined />
          <span>返回</span>
        </button>

        <div className="settings-search">
          <SearchOutlined />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索设置" />
        </div>

        <nav className="settings-nav-list">
          {visibleSections.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`settings-nav-item ${section === s.key ? 'is-active' : ''}`}
              onClick={() => setSection(s.key)}
            >
              {s.icon}
              <span>{s.label}</span>
            </button>
          ))}
          {!visibleSections.length && (
            <Typography.Text type="secondary" style={{ padding: '8px 10px', fontSize: 12 }}>
              没有匹配的设置项
            </Typography.Text>
          )}
        </nav>
      </aside>

      <main className="settings-main">
        {section === 'model' && <ModelSection />}
        {section === 'audience' && (
          <AudienceSection
            defaultAudience={defaultAudience}
            setDefaultAudience={setDefaultAudience}
          />
        )}
        {section === 'privacy' && <PrivacySection />}
        {section === 'data' && <DataSection onWiped={() => setSettingsOpen(false)} />}
      </main>
    </div>
  )
}

function AudienceSection({
  defaultAudience,
  setDefaultAudience
}: {
  defaultAudience: Audience
  setDefaultAudience: (a: Audience) => void
}): React.JSX.Element {
  return (
    <div className="settings-panel">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        默认学习人群
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        新建对话沿用此默认。单次对话可在中栏覆盖，不影响全局默认与其他对话。
      </Typography.Paragraph>

      <div className="settings-card">
        <Radio.Group
          value={defaultAudience}
          onChange={(e) => setDefaultAudience(e.target.value as Audience)}
        >
          {AUDIENCE_OPTIONS.map((a) => (
            <Radio key={a} value={a} style={{ display: 'block', marginBottom: 12 }}>
              {audienceLabel(a)}
            </Radio>
          ))}
        </Radio.Group>
      </div>
    </div>
  )
}

function PrivacySection(): React.JSX.Element {
  return (
    <div className="settings-panel">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        隐私说明
      </Typography.Title>
      <div className="settings-card">
        <Alert
          type="info"
          showIcon
          message="资料默认保存在本机知识库"
          description="讲解与练习请求会把必要片段发送到你配置的模型服务。首版不做账号、套餐与用量计费。"
        />
      </div>
    </div>
  )
}

function DataSection({ onWiped }: { onWiped: () => void }): React.JSX.Element {
  const { wipeAllLocalData } = usePrototype()
  const [busy, setBusy] = useState(false)

  const confirmWipe = (): void => {
    Modal.confirm({
      title: '删除全部本地数据？',
      okText: '确认删除',
      okType: 'danger',
      cancelText: '取消',
      centered: true,
      content: (
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          将永久删除本机的知识库、资料文件、对话、练习、学习记录与模型密钥，且不可恢复。取消则保留全部数据。
        </Typography.Paragraph>
      ),
      onOk: async () => {
        setBusy(true)
        try {
          const ok = await wipeAllLocalData()
          if (ok) {
            message.success('已删除全部本地数据')
            onWiped()
          }
        } finally {
          setBusy(false)
        }
      }
    })
  }

  return (
    <div className="settings-panel">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        数据删除
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        删除全部数据会清除知识库、资料、对话、练习、记录和密钥，且不可恢复。
      </Typography.Paragraph>
      <div className="settings-card">
        <Button danger loading={busy} onClick={confirmWipe}>
          删除全部数据
        </Button>
      </div>
    </div>
  )
}
