import {
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ReadOutlined
} from '@ant-design/icons'
import { Button, Tooltip } from 'antd'
import { useEffect } from 'react'
import { CenterPane } from '../components/studio/CenterPane'
import { LeftSidebar } from '../components/studio/LeftSidebar'
import { RightCitePane } from '../components/studio/RightCitePane'
import { StudioTopBar } from '../components/studio/StudioTopBar'
import { usePrototype } from '../state/PrototypeStore'
import { SettingsPage } from './SettingsPage'

/** 窄窗自动收起来源/侧栏；变宽不强制展开（尊重用户手动折叠） */
function useShellResponsiveLayout(
  setLeftCollapsed: (v: boolean) => void,
  setRightCollapsed: (v: boolean) => void
): void {
  useEffect(() => {
    const apply = (): void => {
      const w = window.innerWidth
      if (w < 1024) setRightCollapsed(true)
      if (w < 860) setLeftCollapsed(true)
    }

    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [setLeftCollapsed, setRightCollapsed])
}

export function StudioPage(): React.JSX.Element {
  const {
    settingsOpen,
    leftCollapsed,
    rightCollapsed,
    setLeftCollapsed,
    setRightCollapsed
  } = usePrototype()

  useShellResponsiveLayout(setLeftCollapsed, setRightCollapsed)

  if (settingsOpen) {
    return <SettingsPage />
  }

  return (
    <div className="shell-page">
      {leftCollapsed ? (
        <div className="shell-rail">
          <Tooltip title="展开侧栏" placement="right">
            <Button
              type="text"
              icon={<MenuUnfoldOutlined />}
              onClick={() => setLeftCollapsed(false)}
            />
          </Tooltip>
        </div>
      ) : (
        <aside className="shell-sidebar">
          <LeftSidebar />
        </aside>
      )}

      <div className="shell-main">
        <StudioTopBar />
        <div className="shell-main-body">
          <section className="shell-center">
            <CenterPane />
          </section>

          {rightCollapsed ? (
            <div className="shell-rail is-right">
              <Tooltip title="展开来源" placement="left">
                <Button
                  type="text"
                  icon={<ReadOutlined />}
                  onClick={() => setRightCollapsed(false)}
                />
              </Tooltip>
            </div>
          ) : (
            <aside className="shell-cite">
              <div className="cite-header">
                <span>来源</span>
                <Button
                  type="text"
                  size="small"
                  icon={<MenuFoldOutlined />}
                  onClick={() => setRightCollapsed(true)}
                  aria-label="收起来源"
                />
              </div>
              <RightCitePane />
            </aside>
          )}
        </div>
      </div>
    </div>
  )
}
