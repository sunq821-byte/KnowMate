import {
  ArrowLeftOutlined,
  EllipsisOutlined,
  FilePdfOutlined,
  ImportOutlined,
  ReloadOutlined,
  SearchOutlined
} from '@ant-design/icons'
import { Button, Dropdown, Empty, Input, Modal, Result, Spin, Typography } from 'antd'
import type { MenuProps } from 'antd'
import { useEffect, useMemo, useState } from 'react'
import type { DocumentItem, ParseStatus } from '../../mock/demoData'
import { isLearnableDoc } from '../../lib/mappers'
import { usePrototype } from '../../state/PrototypeStore'
import { DocumentTree } from './DocumentTree'
import { RetrievalDebugPanel } from './RetrievalDebugPanel'

function statusMeta(status: ParseStatus): { label: string; tone: string } {
  switch (status) {
    case 'queued':
      return { label: '等待解析', tone: 'processing' }
    case 'ready':
      return { label: '可学习', tone: 'ready' }
    case 'parsing':
      return { label: '解析中', tone: 'processing' }
    case 'indexing':
      return { label: '整理章节中', tone: 'processing' }
    case 'failed':
      return { label: '解析失败', tone: 'failed' }
    case 'index_failed':
      return { label: '索引失败', tone: 'failed' }
    case 'no_text':
      return { label: '无法提取文本', tone: 'muted' }
    case 'partial':
      return { tone: 'partial', label: '部分可学习' }
    case 'cancelled':
      return { label: '已取消', tone: 'muted' }
    case 'interrupted':
      return { label: '已中断', tone: 'muted' }
    default:
      return { label: '状态暂时无法读取', tone: 'muted' }
  }
}

function isInProgress(status: ParseStatus): boolean {
  return status === 'queued' || status === 'parsing' || status === 'indexing'
}

function canReparse(status: ParseStatus): boolean {
  return (
    status === 'failed' ||
    status === 'no_text' ||
    status === 'cancelled' ||
    status === 'interrupted' ||
    status === 'index_failed' ||
    status === 'partial' ||
    status === 'ready'
  )
}

function statusLabel(doc: DocumentItem): string {
  const base = statusMeta(doc.parseStatus).label
  if (isInProgress(doc.parseStatus) && doc.parseProgress && doc.parseProgress.total > 0) {
    return `${base} ${doc.parseProgress.done}/${doc.parseProgress.total}`
  }
  return base
}

export function KnowledgeBasePane(): React.JSX.Element {
  const {
    documents,
    kbLoadState,
    kbFocusDocId,
    kbListNonce,
    setImportOpen,
    retryKbLoad,
    simulateKbError,
    setScopeFromKb,
    clearKbFocus,
    removeDocument,
    cancelParse,
    reparseDocument,
    loadChaptersForDoc
  } = usePrototype()

  const [query, setQuery] = useState('')
  /** 与 kbListNonce 绑定：nonce 变化时自动失效，避免 effect 内 setState */
  const [localPick, setLocalPick] = useState<{ nonce: number; id: string | null }>({
    nonce: kbListNonce,
    id: null
  })
  const pickedId = localPick.nonce === kbListNonce ? localPick.id : null
  const viewingId = kbFocusDocId ?? pickedId

  useEffect(() => {
    if (!viewingId) return
    const doc = documents.find((d) => d.id === viewingId)
    if (!doc) return
    if ((doc.parseStatus === 'ready' || doc.parseStatus === 'partial') && !doc.chapters.length) {
      void loadChaptersForDoc(viewingId)
    }
  }, [viewingId, documents, loadChaptersForDoc])

  const pickDoc = (id: string): void => {
    setLocalPick({ nonce: kbListNonce, id })
  }

  const docMenu = (doc: DocumentItem): MenuProps['items'] => {
    const items: MenuProps['items'] = [
      {
        key: 'open',
        label: '查看',
        onClick: () => pickDoc(doc.id)
      }
    ]
    if (isLearnableDoc(doc)) {
      items.push({
        key: 'scope',
        label: '设为当前对话范围',
        onClick: () => setScopeFromKb(doc.id)
      })
    }
    if (isInProgress(doc.parseStatus)) {
      items.push({
        key: 'cancel',
        label: '取消解析',
        onClick: () => void cancelParse(doc.id)
      })
    }
    if (canReparse(doc.parseStatus) && !isInProgress(doc.parseStatus)) {
      items.push({
        key: 'reparse',
        label: '重新解析',
        onClick: () => void reparseDocument(doc.id)
      })
    }
    items.push({
      key: 'remove',
      label: '移除…',
      danger: true,
      onClick: () => {
        Modal.confirm({
          title: '移除这份资料？',
          content: `将从知识库移除「${doc.title}」。该资料将不再作为回答依据；已有对话会保留，但来源会失效。`,
          okText: '移除',
          okButtonProps: { danger: true },
          cancelText: '取消',
          onOk: () => removeDocument(doc.id)
        })
      }
    })
    return items
  }

  const clearPick = (): void => {
    setLocalPick({ nonce: kbListNonce, id: null })
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return documents
    return documents.filter((d) => d.title.toLowerCase().includes(q))
  }, [documents, query])

  const viewing = documents.find((d) => d.id === viewingId) ?? null

  if (kbLoadState === 'loading') {
    return (
      <div className="center-empty">
        <Spin tip="加载知识库…">
          <div style={{ padding: 48 }} />
        </Spin>
      </div>
    )
  }

  if (kbLoadState === 'error') {
    return (
      <Result
        status="error"
        title="知识库暂时打不开"
        subTitle="请重试。不得伪装成空库。"
        extra={
          <Button type="primary" icon={<ReloadOutlined />} onClick={retryKbLoad}>
            重试
          </Button>
        }
      />
    )
  }

  if (viewing) {
    return (
      <DocumentDetail
        doc={viewing}
        onBack={() => {
          clearPick()
          clearKbFocus()
        }}
        onUseDoc={() => setScopeFromKb(viewing.id)}
        onSelectChapter={(chapterId) => setScopeFromKb(viewing.id, chapterId)}
      />
    )
  }

  return (
    <div className="kb-pane">
      <div className="kb-pane-head">
        <Typography.Title level={3} style={{ margin: 0 }}>
          知识库
        </Typography.Title>
        <div className="kb-pane-actions">
          <Button type="text" size="small" onClick={simulateKbError}>
            模拟失败
          </Button>
          <Button
            type="primary"
            icon={<ImportOutlined />}
            onClick={() => setImportOpen(true, 'library')}
          >
            导入教材
          </Button>
        </div>
      </div>

      {!documents.length ? (
        <div className="center-empty" style={{ paddingTop: 48 }}>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Typography.Title level={4} style={{ marginTop: 0 }}>
                把教材放进知识库，然后直接问，或选中一章再学
              </Typography.Title>
            }
          >
            <Button
              type="primary"
              icon={<ImportOutlined />}
              onClick={() => setImportOpen(true, 'library')}
            >
              导入教材
            </Button>
          </Empty>
        </div>
      ) : (
        <>
          <Input
            className="kb-search"
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />

          <div className="kb-table">
            <div className="kb-table-head">
              <span className="kb-col-name">名称</span>
              <span className="kb-col-type">类型</span>
              <span className="kb-col-status">状态</span>
              <span className="kb-col-actions" />
            </div>

            {filtered.length === 0 ? (
              <div className="kb-table-empty">没有匹配的资料</div>
            ) : (
              filtered.map((doc) => {
                const st = statusMeta(doc.parseStatus)
                return (
                  <div
                    key={doc.id}
                    className="kb-table-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => pickDoc(doc.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') pickDoc(doc.id)
                    }}
                  >
                    <span className="kb-col-name">
                      <FilePdfOutlined className="kb-file-icon" />
                      <span className="kb-file-name" title={doc.title}>
                        {doc.title}
                      </span>
                    </span>
                    <span className="kb-col-type">PDF</span>
                    <span className="kb-col-status">
                      <span className={`kb-status kb-status-${st.tone}`}>
                        <i />
                        {statusLabel(doc)}
                      </span>
                    </span>
                    <span
                      className="kb-col-actions"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <Dropdown menu={{ items: docMenu(doc) }} trigger={['click']}>
                        <Button type="text" size="small" icon={<EllipsisOutlined />} />
                      </Dropdown>
                    </span>
                  </div>
                )
              })
            )}
          </div>

          <RetrievalDebugPanel />
        </>
      )}
    </div>
  )
}

function DocumentDetail({
  doc,
  onBack,
  onUseDoc,
  onSelectChapter
}: {
  doc: DocumentItem
  onBack: () => void
  onUseDoc: () => void
  onSelectChapter: (chapterId: string) => void
}): React.JSX.Element {
  const { cancelParse, reparseDocument } = usePrototype()
  const st = statusMeta(doc.parseStatus)
  const learnable = isLearnableDoc(doc)

  return (
    <div className="kb-pane kb-detail">
      <div className="kb-detail-top">
        <Button type="text" icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回列表
        </Button>
        <div style={{ display: 'flex', gap: 8 }}>
          {isInProgress(doc.parseStatus) && (
            <Button onClick={() => void cancelParse(doc.id)}>取消解析</Button>
          )}
          {canReparse(doc.parseStatus) && !isInProgress(doc.parseStatus) && (
            <Button onClick={() => void reparseDocument(doc.id)}>重新解析</Button>
          )}
          <Button type="primary" disabled={!learnable} onClick={onUseDoc}>
            设为当前范围
          </Button>
        </div>
      </div>

      <div className="kb-detail-title">
        <FilePdfOutlined className="kb-file-icon" />
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {doc.title}
          </Typography.Title>
          <div className="kb-detail-meta">
            <span>PDF</span>
            <span className={`kb-status kb-status-${st.tone}`}>
              <i />
              {statusLabel(doc)}
            </span>
          </div>
        </div>
      </div>

      {doc.warning && <Typography.Paragraph type="secondary">{doc.warning}</Typography.Paragraph>}

      <Typography.Paragraph type="secondary">
        {learnable
          ? '点选章节写入当前对话范围。不展示上传人等无关信息。'
          : '资料尚未可学习，不能设为学习范围。'}
      </Typography.Paragraph>

      <div className="kb-detail-tree">
        <DocumentTree doc={doc} onSelectChapter={learnable ? onSelectChapter : undefined} />
      </div>
    </div>
  )
}
