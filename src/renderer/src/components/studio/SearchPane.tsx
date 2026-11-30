import { PlusOutlined, SearchOutlined } from '@ant-design/icons'
import { Button, Empty, Input, Typography } from 'antd'
import { useEffect } from 'react'
import { displayConversationTitle } from '../../lib/mappers'
import { usePrototype } from '../../state/PrototypeStore'

export function SearchPane(): React.JSX.Element {
  const {
    conversations,
    searchQuery,
    searchResults,
    setSearchQuery,
    runConversationSearch,
    openConversation,
    newChat
  } = usePrototype()

  useEffect(() => {
    const handle = window.setTimeout(() => {
      runConversationSearch(searchQuery)
    }, 200)
    return () => window.clearTimeout(handle)
  }, [searchQuery, runConversationSearch])

  return (
    <div className="search-pane">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        搜索对话
      </Typography.Title>
      <Input
        size="large"
        prefix={<SearchOutlined />}
        placeholder="按标题搜索…"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        allowClear
        style={{ marginBottom: 20, maxWidth: 520 }}
      />

      {!conversations.length ? (
        <Empty description="还没有对话" image={Empty.PRESENTED_IMAGE_SIMPLE}>
          <Button type="primary" icon={<PlusOutlined />} onClick={newChat}>
            新建对话
          </Button>
        </Empty>
      ) : !searchQuery.trim() ? (
        <Typography.Text type="secondary">输入关键词开始搜索</Typography.Text>
      ) : !searchResults.length ? (
        <Empty description="没有找到对话" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      ) : (
        <div className="search-results">
          {searchResults.map((c) => (
            <button
              key={c.id}
              type="button"
              className="search-result-row"
              onClick={() => openConversation(c.id)}
            >
              <strong>{displayConversationTitle(c.title)}</strong>
              <span>{c.updatedAt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
