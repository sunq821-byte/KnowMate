import logoUrl from '../assets/logo.png'

interface BrandLogoProps {
  /** 显示边长（px） */
  size?: number
  className?: string
  /** 无障碍文本；装饰性图标可传空 */
  alt?: string
}

/** 知伴品牌图形：透明底节点标识（无白底方块） */
export function BrandLogo({
  size = 28,
  className = 'brand-logo',
  alt = '知伴'
}: BrandLogoProps): React.JSX.Element {
  return (
    <img
      src={logoUrl}
      alt={alt}
      className={className}
      width={size}
      height={size}
      style={{ width: size, height: size, background: 'transparent' }}
      draggable={false}
      decoding="async"
    />
  )
}
