/**
 * 品牌件 —— 一个软件一个 logo（design-spec §八.8），全家产品同脸。
 * 真源资产：~/openmate/public/app-icon-512.png（openmate top-bar.tsx 36px SuperAvatar 用的就是它），
 * 随包收进 assets/ 并以 data URI 内嵌（tsup loader:.png=dataurl）——消费方零配置即显真 logo。
 * 变体 assets/logo.svg 同目录随包（需要矢量/静态端点的消费方自行引用）。
 */
import rawLogo from '../../assets/app-icon-512.png';
// 双构建器类型差（tsup=data URI 字符串 / turbopack=StaticImageData）——归一恒为字符串 src
const logo: string | { src: string } = rawLogo as unknown as string | { src: string };

/** 规范 logo（app-icon-512.png）——AppShell 默认 logo 资产，缺省即全产品同脸 */
export const OPENFACE_LOGO_SRC: string = typeof logo === 'string' ? logo : logo.src;
