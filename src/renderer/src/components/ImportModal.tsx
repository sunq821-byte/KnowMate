import { InboxOutlined } from '@ant-design/icons'
import { Alert, Button, List, Modal, Space, Tag, Typography, message } from 'antd'
import { useState } from 'react'
import type { DocumentImportItemResult } from '../../../shared/ipc'
import { usePrototype } from '../state/PrototypeStore'

type RowStatus = 'ok' | 'fail' | 'dup'

interface ImportRow {
  id: string
  fileName: string
  status: RowStatus
  message: string
  documentId?: string
  filePath?: string
  duplicateOfDocumentId?: string
}

function toRow(item: DocumentImportItemResult, index: number): ImportRow {
  if (item.needsDuplicateChoice) {
    return {
      id: `dup-${index}-${item.fileName}`,
      fileName: item.fileName,
      status: 'dup',
      message: item.message ?? '这份资料已在知识库',
      filePath: item.filePath,
      duplicateOfDocumentId: item.duplicateOfDocumentId
    }
  }
  if (item.ok) {
    return {
      id: `ok-${item.documentId ?? index}`,
      fileName: item.fileName,
      status: 'ok',
      message: '已入库，等待解析',
      documentId: item.documentId
    }
  }
  return {
    id: `fail-${index}-${item.fileName}`,
    fileName: item.fileName,
    status: 'fail',
    message: item.message ?? item.code ?? '导入失败'
  }
}

export function ImportModal(): React.JSX.Element {
  const {
    importOpen,
    importOrigin,
    currentConversationId,
    setImportOpen,
    refreshDocuments,
    onConversationImported
  } = usePrototype()

  const [rows, setRows] = useState<ImportRow[]>([])
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'done'>('idle')

  const reset = (): void => {
    setRows([])
    setPhase('idle')
    setBusy(false)
  }

  const handleClose = (): void => {
    setImportOpen(false)
    reset()
  }

  const ensureConversationId = async (): Promise<string | null> => {
    if (currentConversationId) return currentConversationId
    const api = window.knowmate
    if (!api?.conversation?.create) {
      message.error('无法创建对话')
      return null
    }
    const created = await api.conversation.create({})
    if (!created.ok) {
      message.error(created.message)
      return null
    }
    await onConversationImported(created.data.conversation)
    return created.data.conversation.id
  }

  const runImport = async (): Promise<void> => {
    const api = window.knowmate
    if (!api?.document?.import) {
      message.error('导入接口不可用')
      return
    }

    setBusy(true)
    try {
      let conversationId: string | undefined
      if (importOrigin === 'conversation') {
        const id = await ensureConversationId()
        if (!id) return
        conversationId = id
      }

      const result = await api.document.import(
        importOrigin === 'conversation' && conversationId
          ? { origin: 'conversation', conversationId }
          : { origin: 'library' }
      )

      if (!result.ok) {
        message.error(result.message)
        return
      }

      if (result.data.results.length === 0) {
        setPhase('idle')
        setRows([])
        return
      }

      setRows(result.data.results.map(toRow))
      setPhase('done')
      await refreshDocuments()
      if (importOrigin === 'conversation' && conversationId) {
        await onConversationImported(undefined, conversationId)
      }
    } finally {
      setBusy(false)
    }
  }

  const resolveDup = async (
    row: ImportRow,
    action: 'open_existing' | 'import_as_new'
  ): Promise<void> => {
    const api = window.knowmate
    if (!api?.document?.resolveDuplicate || !row.filePath) {
      message.error('无法处理重复资料')
      return
    }

    setBusy(true)
    try {
      const conversationId =
        importOrigin === 'conversation' ? (currentConversationId ?? undefined) : undefined

      const result = await api.document.resolveDuplicate({
        filePath: row.filePath,
        action,
        conversationId
      })

      if (!result.ok) {
        message.error(result.message)
        return
      }

      const next = toRow(result.data, Date.now())
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...next, id: row.id } : r)))
      await refreshDocuments()
      if (conversationId) {
        await onConversationImported(undefined, conversationId)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="导入到知识库"
      open={importOpen}
      onCancel={handleClose}
      footer={[
        <Button key="close" onClick={handleClose}>
          关闭
        </Button>
      ]}
      width={560}
      destroyOnHidden
      afterOpenChange={(open) => {
        if (open) reset()
      }}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={
          importOrigin === 'conversation'
            ? '选择的 PDF 会入库，并通过的资料设为当前对话范围'
            : '选择本地 PDF 导入知识库。通过校验后状态为「等待解析」。'
        }
      />

      <div
        role="button"
        tabIndex={0}
        style={{
          marginBottom: 16,
          padding: '24px 16px',
          textAlign: 'center',
          cursor: busy ? 'wait' : 'pointer',
          border: '1px dashed #d9d9d9',
          borderRadius: 8,
          background: '#fafafa'
        }}
        onClick={() => {
          if (!busy) void runImport()
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !busy) {
            e.preventDefault()
            void runImport()
          }
        }}
      >
        <p style={{ marginBottom: 8 }}>
          <InboxOutlined style={{ fontSize: 40, color: '#1677ff' }} />
        </p>
        <p style={{ marginBottom: 4, fontSize: 16 }}>
          {busy ? '处理中…' : '点击选择 PDF（可多选，最多 10 个）'}
        </p>
        <p style={{ margin: 0, color: 'rgba(0,0,0,0.45)' }}>
          由系统对话框选文件；校验与落盘在主进程完成
        </p>
      </div>

      {phase === 'idle' && !busy && (
        <Typography.Text type="secondary">尚未选择文件</Typography.Text>
      )}

      {rows.length > 0 && (
        <List
          header={<Typography.Text strong>导入结果</Typography.Text>}
          dataSource={rows}
          renderItem={(item) => (
            <List.Item>
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <Space wrap>
                  <Typography.Text>{item.fileName}</Typography.Text>
                  {item.status === 'ok' && <Tag color="success">已入库</Tag>}
                  {item.status === 'fail' && <Tag color="error">失败</Tag>}
                  {item.status === 'dup' && <Tag color="warning">重复</Tag>}
                </Space>
                <Typography.Text type="secondary">{item.message}</Typography.Text>
                {item.status === 'dup' && (
                  <Space>
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={() => void resolveDup(item, 'open_existing')}
                    >
                      打开已有资料
                    </Button>
                    <Button
                      size="small"
                      disabled={busy}
                      onClick={() => void resolveDup(item, 'import_as_new')}
                    >
                      仍作为新资料导入
                    </Button>
                  </Space>
                )}
              </Space>
            </List.Item>
          )}
        />
      )}
    </Modal>
  )
}
