import {
  BookOutlined,
  CompassOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  HomeOutlined,
  MenuFoldOutlined,
  PlusOutlined,
  PushpinOutlined,
  QuestionCircleOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined
} from '@ant-design/icons'
import { Button, Dropdown, Modal, Tooltip, message } from 'antd'
import type { MenuProps } from 'antd'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  formatRelativeShort,
  shortDocName,
  type Conversation,
  type DocumentItem
} from '../../mock/demoData'
import { displayConversationTitle } from '../../lib/mappers'
import { usePrototype } from '../../state/PrototypeStore'
import { BrandLogo } from '../BrandLogo'

interface RepoBucket {
  key: string
  title: string
  kind: 'document' | 'library'
  items: Conversation[]
}

function primaryDocumentId(c: Conversation): string | null {
  if (c.scope.kind === 'documents' && c.scope.documentIds[0]) {
    return c.scope.documentIds[0]
  }
  if (c.scope.kind === 'chapters' && c.scope.items[0]) {
    return c.scope.items[0].documentId
  }
  return null
}

function sortChats(a: Conversation, b: Conversation): number {
  return b.updatedAt.localeCompare(a.updatedAt)
}

function buildRepoBuckets(conversations: Conversation[], documents: DocumentItem[]): RepoBucket[] {
  const byDoc = new Map<string, Conversation[]>()
  const library: Conversation[] = []

  for (const c of conversations) {
    const docId = primaryDocumentId(c)
    if (!docId) {
      library.push(c)
      continue
    }
    const list = byDoc.get(docId) ?? []
    list.push(c)
    byDoc.set(docId, list)
  }

  const buckets: RepoBucket[] = []

  for (const doc of documents) {
    const items = byDoc.get(doc.id)
    if (!items?.length) continue
    buckets.push({
      key: doc.id,
      title: shortDocName(doc.title),
      kind: 'document',
      items: [...items].sort(sortChats)
    })
    byDoc.delete(doc.id)
  }

  for (const [docId, items] of byDoc) {
    buckets.push({
      key: docId,
      title: shortDocName(items[0]?.scope.label.split('、')[0] ?? docId),
      kind: 'document',
      items: [...items].sort(sortChats)
    })
  }

  if (library.length) {
    buckets.push({
      key: 'library',
      title: '全库',
      kind: 'library',
      items: [...library].sort(sortChats)
    })
  }

  return buckets
}

export function LeftSidebar(): React.JSX.Element {
  const {
    conversations,
    documents,
    currentConversationId,
    centerMode,
    newChat,
    newChatInRepo,
    openConversation,
    renameConversation,
    deleteConversation,
    togglePinConversation,
    moveConversationToRepo,
    removeDocument,
    openDocumentInKb,
    openKbList,
    setScopeFromKb,
    setCenterMode,
    setLeftCollapsed,
    setSettingsOpen
  } = usePrototype()

  const buckets = useMemo(
    () => buildRepoBuckets(conversations, documents),
    [conversations, documents]
  )

  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const b of buckets) init[b.key] = true
    return init
  })

  const [renameId, setRenameId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const renameOriginalRef = useRef('')
  /** blur 由 Esc 取消触发时跳过保存 */
  const skipBlurSaveRef = useRef(false)

  const toggle = (key: string): void => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  useEffect(() => {
    if (!renameId) return
    const el = renameInputRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [renameId])

  const cancelRename = (): void => {
    skipBlurSaveRef.current = true
    setRenameId(null)
    setRenameValue('')
    setRenameSaving(false)
  }

  const commitRename = async (): Promise<boolean> => {
    if (!renameId || renameSaving) return false
    const trimmed = renameValue.trim()
    if (!trimmed) {
      message.error('标题不能为空')
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
      return false
    }
    if (trimmed.length > 40) {
      message.error('标题不能超过 40 字')
      renameInputRef.current?.focus()
      return false
    }
    if (trimmed === renameOriginalRef.current.trim()) {
      setRenameId(null)
      setRenameValue('')
      return true
    }

    setRenameSaving(true)
    const ok = await renameConversation(renameId, trimmed)
    setRenameSaving(false)
    if (!ok) {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
      return false
    }
    setRenameId(null)
    setRenameValue('')
    return true
  }

  const openRename = (c: Conversation): void => {
    const title = displayConversationTitle(c.title)
    renameOriginalRef.current = title
    skipBlurSaveRef.current = false
    setRenameId(c.id)
    setRenameValue(title)
  }

  const onChatRowClick = async (id: string): Promise<void> => {
    if (renameId && renameId !== id) {
      const saved = await commitRename()
      if (!saved) return
    }
    if (renameId === id) return
    openConversation(id)
  }

  const repoMenu = (bucket: RepoBucket): MenuProps => {
    const repoId = bucket.kind === 'library' ? null : bucket.key
    const items: MenuProps['items'] = [
      {
        key: 'new',
        icon: <PlusOutlined />,
        label: '新建对话',
        onClick: () => {
          newChatInRepo(repoId)
          setExpanded((prev) => ({ ...prev, [bucket.key]: true }))
        }
      }
    ]

    if (bucket.kind === 'document') {
      items.push(
        {
          key: 'open-kb',
          icon: <FolderOpenOutlined />,
          label: '在知识库中打开',
          onClick: () => openDocumentInKb(bucket.key)
        },
        {
          key: 'set-scope',
          icon: <BookOutlined />,
          label: '设为当前对话范围',
          onClick: () => setScopeFromKb(bucket.key)
        },
        { type: 'divider' },
        {
          key: 'remove',
          icon: <DeleteOutlined />,
          label: '移除资料…',
          danger: true,
          onClick: () => {
            Modal.confirm({
              title: '移除这份资料？',
              content: `将从知识库移除「${bucket.title}」。该资料将不再作为回答依据；已有对话会保留，但来源会失效。`,
              okText: '移除',
              okButtonProps: { danger: true },
              cancelText: '取消',
              onOk: () => removeDocument(bucket.key)
            })
          }
        }
      )
    }

    return { items }
  }

  const chatMenu = (c: Conversation): MenuProps => {
    const moveChildren: MenuProps['items'] = [
      {
        key: 'move-library',
        label: '全库',
        onClick: () => moveConversationToRepo(c.id, null)
      },
      ...documents.map((d) => ({
        key: `move-${d.id}`,
        label: shortDocName(d.title),
        onClick: () => moveConversationToRepo(c.id, d.id)
      }))
    ]

    return {
      items: [
        {
          key: 'open',
          icon: <FolderOpenOutlined />,
          label: '打开',
          onClick: () => {
            void onChatRowClick(c.id)
          }
        },
        {
          key: 'rename',
          icon: <EditOutlined />,
          label: '重命名',
          onClick: () => openRename(c)
        },
        {
          key: 'pin',
          icon: <PushpinOutlined />,
          label: '置顶（未接入）',
          disabled: true,
          onClick: () => togglePinConversation(c.id)
        },
        { type: 'divider' },
        {
          key: 'move',
          label: '设范围到…',
          children: moveChildren
        },
        { type: 'divider' },
        {
          key: 'delete',
          icon: <DeleteOutlined />,
          label: '删除对话…',
          danger: true,
          onClick: () => {
            Modal.confirm({
              title: '删除这条对话？',
              content: `将删除「${displayConversationTitle(c.title)}」。不会删除知识库中的教材。`,
              okText: '删除',
              okButtonProps: { danger: true },
              cancelText: '取消',
              onOk: () => deleteConversation(c.id)
            })
          }
        }
      ]
    }
  }

  return (
    <div className="sidebar-root">
      <div className="sidebar-brand">
        <div className="sidebar-brand-left">
          <span className="brand-mark" aria-hidden>
            <BrandLogo size={28} alt="" />
          </span>
          <span className="brand-name">知伴</span>
        </div>
        <Tooltip title="收起侧栏">
          <Button
            type="text"
            size="small"
            icon={<MenuFoldOutlined />}
            onClick={() => setLeftCollapsed(true)}
          />
        </Tooltip>
      </div>

      <button type="button" className="sidebar-new-chat" onClick={newChat}>
        <PlusOutlined />
        <span>新建对话</span>
        <kbd>Ctrl N</kbd>
      </button>

      <nav className="sidebar-nav">
        <button
          type="button"
          className={`sidebar-nav-item ${centerMode === 'search' ? 'is-active' : ''}`}
          onClick={() => setCenterMode('search')}
        >
          <SearchOutlined />
          <span>搜索对话</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav-item ${centerMode === 'kb' ? 'is-active' : ''}`}
          onClick={openKbList}
        >
          <BookOutlined />
          <span>知识库</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav-item ${centerMode === 'records' ? 'is-active' : ''}`}
          onClick={() => setCenterMode('records')}
        >
          <CompassOutlined />
          <span>学习记录</span>
        </button>
      </nav>

      <div className="sidebar-scroll">
        <div className="repo-section-head">
          <span>按资料</span>
        </div>

        {!buckets.length && (
          <div style={{ padding: '8px 12px', color: '#6b7280', fontSize: 12 }}>
            还没有对话。点上方「新建对话」开始。
          </div>
        )}

        {buckets.map((bucket) => {
          const open = expanded[bucket.key] !== false
          const repoId = bucket.kind === 'library' ? null : bucket.key
          return (
            <div key={bucket.key} className="repo-bucket">
              <Dropdown menu={repoMenu(bucket)} trigger={['contextMenu']}>
                <div className="repo-folder">
                  <button
                    type="button"
                    className="repo-folder-main"
                    onClick={() => toggle(bucket.key)}
                    title={bucket.title}
                  >
                    <span className="repo-folder-left">
                      {open ? <DownOutlined /> : <RightOutlined />}
                      {bucket.kind === 'library' ? <HomeOutlined /> : <FolderOutlined />}
                      <span className="repo-folder-name">{bucket.title}</span>
                    </span>
                  </button>
                  <Tooltip
                    title={
                      bucket.kind === 'library'
                        ? '在全库新建对话'
                        : `在「${bucket.title}」下新建对话`
                    }
                  >
                    <button
                      type="button"
                      className="repo-folder-add"
                      aria-label="在此资料下新建对话"
                      onClick={(e) => {
                        e.stopPropagation()
                        newChatInRepo(repoId)
                        setExpanded((prev) => ({ ...prev, [bucket.key]: true }))
                      }}
                    >
                      <PlusOutlined />
                    </button>
                  </Tooltip>
                </div>
              </Dropdown>

              {open &&
                bucket.items.map((c) => {
                  const title = displayConversationTitle(c.title)
                  const editing = renameId === c.id
                  const rowClass = `repo-chat ${
                    centerMode === 'chat' && currentConversationId === c.id ? 'is-active' : ''
                  } ${editing ? 'is-editing' : ''}`

                  if (editing) {
                    return (
                      <div key={c.id} className={rowClass}>
                        <span className="repo-chat-dot" aria-hidden />
                        <input
                          ref={renameInputRef}
                          className="repo-chat-rename"
                          value={renameValue}
                          maxLength={40}
                          disabled={renameSaving}
                          aria-label="重命名对话"
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation()
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void commitRename()
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelRename()
                            }
                          }}
                          onBlur={() => {
                            if (skipBlurSaveRef.current) {
                              skipBlurSaveRef.current = false
                              return
                            }
                            void commitRename()
                          }}
                        />
                      </div>
                    )
                  }

                  return (
                    <Dropdown key={c.id} menu={chatMenu(c)} trigger={['contextMenu']}>
                      <div
                        role="button"
                        tabIndex={0}
                        className={rowClass}
                        onClick={() => {
                          void onChatRowClick(c.id)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            void onChatRowClick(c.id)
                          }
                        }}
                        title={title}
                      >
                        <span className="repo-chat-dot" aria-hidden />
                        <span className="repo-chat-title">{title}</span>
                        <span className="repo-chat-time">{formatRelativeShort(c.updatedAt)}</span>
                      </div>
                    </Dropdown>
                  )
                })}
            </div>
          )
        })}
      </div>

      <div className="sidebar-footer">
        <button type="button" className="sidebar-nav-item" onClick={() => setSettingsOpen(true)}>
          <SettingOutlined />
          <span>设置</span>
        </button>
        <button type="button" className="sidebar-nav-item" disabled>
          <QuestionCircleOutlined />
          <span>帮助（占位）</span>
        </button>
      </div>
    </div>
  )
}
