import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  Popconfirm,
  Space,
  Tag,
  Typography,
  message
} from 'antd'
import { useState } from 'react'
import { DISCLOSURE_CHECKBOX_LABEL, DISCLOSURE_ITEMS } from '../lib/disclosure'
import { usePrototype } from '../state/PrototypeStore'

type TestState = { kind: 'idle' } | { kind: 'ok' } | { kind: 'fail'; code: string; message: string }

function isHttpUrl(text: string): boolean {
  try {
    const u = new URL(text.trim())
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname
  } catch {
    return false
  }
}

/** 模型服务（FR-SET-001 / 002）。密钥明文只在输入框 state 中停留，保存后清空，永远不会再被读回。 */
export function ModelSection(): React.JSX.Element {
  const { modelSettings, modelConfigured, refreshModelSettings } = usePrototype()

  const savedEndpoint = modelSettings?.endpoint ?? ''
  const savedModel = modelSettings?.modelName ?? ''
  const savedAccepted = modelSettings?.dataDisclosureAccepted ?? false
  const hasKey = modelSettings?.hasKey ?? false

  const [endpoint, setEndpoint] = useState(savedEndpoint)
  const [modelName, setModelName] = useState(savedModel)
  const [accepted, setAccepted] = useState(savedAccepted)
  const [newKey, setNewKey] = useState('')
  const [changingKey, setChangingKey] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [test, setTest] = useState<TestState>({ kind: 'idle' })

  // 保存 / 删除后以 Main 返回的公开视图为准重置表单；密钥输入永远清空
  const [syncedFrom, setSyncedFrom] = useState(modelSettings)
  if (syncedFrom !== modelSettings) {
    setSyncedFrom(modelSettings)
    setEndpoint(modelSettings?.endpoint ?? '')
    setModelName(modelSettings?.modelName ?? '')
    setAccepted(modelSettings?.dataDisclosureAccepted ?? false)
    setNewKey('')
    setChangingKey(false)
  }

  const keyInputVisible = !hasKey || changingKey
  const dirty =
    endpoint.trim() !== savedEndpoint ||
    modelName.trim() !== savedModel ||
    accepted !== savedAccepted ||
    newKey.trim() !== ''

  const endpointError = !endpoint.trim()
    ? '请填写服务地址'
    : !isHttpUrl(endpoint)
      ? '服务地址只支持 http 或 https'
      : null
  const modelError = !modelName.trim() ? '请填写模型名' : null
  const keyError = keyInputVisible && !newKey.trim() ? '请输入完整密钥' : null
  const acceptError = !accepted ? '请先确认数据送出说明' : null
  const hasError = Boolean(endpointError || modelError || keyError || acceptError)

  const onSave = async (): Promise<void> => {
    setShowErrors(true)
    setSaveError(null)
    if (hasError) return
    const api = window.knowmate
    if (!api?.settings?.save) {
      setSaveError('设置接口不可用')
      return
    }
    setSaving(true)
    try {
      const result = await api.settings.save({
        endpoint: endpoint.trim(),
        modelName: modelName.trim(),
        ...(keyInputVisible ? { apiKey: newKey.trim() } : {}),
        dataDisclosureAccepted: true
      })
      if (!result.ok) {
        setSaveError(result.message)
        return
      }
      setShowErrors(false)
      setTest({ kind: 'idle' })
      await refreshModelSettings()
      message.success('已保存')
    } finally {
      setSaving(false)
    }
  }

  const onTest = async (): Promise<void> => {
    const api = window.knowmate
    if (!api?.settings?.test) return
    setTesting(true)
    setTest({ kind: 'idle' })
    try {
      const result = await api.settings.test()
      setTest(
        result.ok ? { kind: 'ok' } : { kind: 'fail', code: result.code, message: result.message }
      )
    } finally {
      setTesting(false)
    }
  }

  const onDeleteKey = async (): Promise<void> => {
    const api = window.knowmate
    if (!api?.settings?.deleteKey) return
    setDeleting(true)
    try {
      const result = await api.settings.deleteKey()
      if (!result.ok) {
        message.error(result.message)
        return
      }
      setTest({ kind: 'idle' })
      setSaveError(null)
      await refreshModelSettings()
      message.success('密钥已删除，学习功能恢复为未配置；资料和对话保留')
    } finally {
      setDeleting(false)
    }
  }

  const busy = saving || testing || deleting

  return (
    <div className="settings-panel">
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        模型服务{' '}
        <Tag color={modelConfigured ? 'success' : 'default'} style={{ verticalAlign: 'middle' }}>
          {modelConfigured ? '已配置' : '未配置'}
        </Tag>
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        没有模型配置时，仍可以导入和查看资料，但不能讲解或出题。
      </Typography.Paragraph>

      <div className="settings-card">
        <Form layout="vertical" requiredMark={false} onFinish={() => void onSave()}>
          <Form.Item
            label="服务地址"
            validateStatus={showErrors && endpointError ? 'error' : undefined}
            help={showErrors ? endpointError : undefined}
          >
            <Input
              placeholder="https://api.example.com/v1"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              disabled={busy}
              autoComplete="off"
            />
          </Form.Item>
          <Form.Item
            label="模型名"
            validateStatus={showErrors && modelError ? 'error' : undefined}
            help={showErrors ? modelError : undefined}
          >
            <Input
              placeholder="例如 gpt-4o-mini"
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              disabled={busy}
              autoComplete="off"
            />
          </Form.Item>
          <Form.Item
            label="API 密钥"
            validateStatus={showErrors && keyError ? 'error' : undefined}
            help={showErrors ? keyError : undefined}
          >
            {keyInputVisible ? (
              <Space.Compact style={{ width: '100%' }}>
                <Input.Password
                  placeholder={hasKey ? '输入新的完整密钥' : '粘贴 API 密钥'}
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                  disabled={busy}
                  autoComplete="off"
                />
                {hasKey && (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setChangingKey(false)
                      setNewKey('')
                    }}
                  >
                    取消更换
                  </Button>
                )}
              </Space.Compact>
            ) : (
              <Space.Compact style={{ width: '100%' }}>
                <Input value="已配置" readOnly disabled />
                <Button disabled={busy} onClick={() => setChangingKey(true)}>
                  更换密钥
                </Button>
                <Popconfirm
                  title="删除密钥？"
                  description="删除后学习功能恢复为未配置，资料和对话会保留。"
                  okText="删除"
                  cancelText="取消"
                  onConfirm={() => void onDeleteKey()}
                >
                  <Button danger disabled={busy} loading={deleting}>
                    删除密钥
                  </Button>
                </Popconfirm>
              </Space.Compact>
            )}
          </Form.Item>

          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message="数据送出说明"
            description={
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {DISCLOSURE_ITEMS.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            }
          />
          <Form.Item
            validateStatus={showErrors && acceptError ? 'error' : undefined}
            help={showErrors ? acceptError : undefined}
          >
            <Checkbox
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              disabled={busy}
            >
              {DISCLOSURE_CHECKBOX_LABEL}
            </Checkbox>
          </Form.Item>

          {saveError && (
            <Alert
              type="error"
              showIcon
              style={{ marginBottom: 12 }}
              message="保存失败"
              description={saveError}
            />
          )}

          <div className="settings-actions">
            <Button type="primary" htmlType="submit" loading={saving} disabled={busy && !saving}>
              保存
            </Button>
            <Button
              onClick={() => void onTest()}
              loading={testing}
              disabled={!modelConfigured || dirty || busy}
            >
              测试连接
            </Button>
            {dirty && modelConfigured && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                有未保存的修改，请先保存再测试
              </Typography.Text>
            )}
          </div>
        </Form>

        {test.kind === 'ok' && (
          <Alert
            style={{ marginTop: 12 }}
            type="success"
            showIcon
            message="连接成功，可以开始学习"
          />
        )}
        {test.kind === 'fail' && (
          <Alert
            style={{ marginTop: 12 }}
            type="error"
            showIcon
            message={test.message}
            description="已填写的内容已保留，配置没有被标成可用；浏览资料和章节不受影响。"
          />
        )}
      </div>
    </div>
  )
}
