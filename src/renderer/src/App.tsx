import { useEffect, useState } from 'react'
import { ConfigProvider, Layout, Typography, Space, Tag, theme } from 'antd'

const { Header, Content } = Layout
const { Title, Paragraph, Text } = Typography

function App(): React.JSX.Element {
  const [pingOk, setPingOk] = useState<boolean | null>(null)

  useEffect(() => {
    let cancelled = false
    const api = window.knowmate
    if (!api?.ping) {
      setPingOk(false)
      return
    }
    void api.ping().then((result) => {
      if (!cancelled) {
        setPingOk(result.ok && result.data.pong === true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <ConfigProvider
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: '#1f6feb',
          borderRadius: 6
        }
      }}
    >
      <Layout style={{ minHeight: '100vh' }}>
        <Header
          style={{
            background: '#0f172a',
            display: 'flex',
            alignItems: 'center',
            paddingInline: 24
          }}
        >
          <Space>
            <Title level={4} style={{ color: '#fff', margin: 0 }}>
              知伴 KnowMate
            </Title>
            <Tag color="blue">脚手架空窗</Tag>
          </Space>
        </Header>
        <Content style={{ padding: 32, maxWidth: 720 }}>
          <Title level={3}>工程已就绪</Title>
          <Paragraph>
            阶段 1 切片 1：electron-vite + React + TypeScript + Ant Design。安全基线：
            <Text code>contextIsolation: true</Text>、<Text code>nodeIntegration: false</Text>；
            <Text code>sandbox</Text> 暂为 false（见 TECH_STACK 附录说明）。
          </Paragraph>
          <Paragraph>
            Preload 桥接状态：{' '}
            {pingOk === null ? (
              <Tag>检测中…</Tag>
            ) : pingOk ? (
              <Tag color="success">knowmate.ping 正常</Tag>
            ) : (
              <Tag color="error">knowmate.ping 失败</Tag>
            )}
          </Paragraph>
          <Paragraph type="secondary">下一切片：SQLite（better-sqlite3）与工作区 CRUD。</Paragraph>
        </Content>
      </Layout>
    </ConfigProvider>
  )
}

export default App
