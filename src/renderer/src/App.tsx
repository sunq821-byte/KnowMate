import { ConfigProvider, theme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { ImportModal } from './components/ImportModal'
import { ScopePickerModal } from './components/ScopePickerModal'
import { StudioPage } from './pages/StudioPage'
import { PrototypeProvider } from './state/PrototypeStore'

function App(): React.JSX.Element {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: theme.defaultAlgorithm,
        token: {
          colorPrimary: '#2563eb',
          colorText: '#111827',
          colorBorder: '#e5e7eb',
          colorBgContainer: '#ffffff',
          borderRadius: 8,
          fontFamily:
            '"Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
        }
      }}
    >
      <PrototypeProvider>
        <StudioPage />
        <ImportModal />
        <ScopePickerModal />
      </PrototypeProvider>
    </ConfigProvider>
  )
}

export default App
