/** 统一文件传输协议（2026-11-22 用户令「好友、AI、群组发送文件都走相同的协议」）。
 *
 *  协议=流式传输（零整读，内存恒定）+ 上传进度 + 路径/校验 + 文件卡；
 *  择路由目标类型决定（同一引擎三条支路）：
 *  - dm（对端=浏览器）：在线且同网=P2P DataChannel 直发；离线/跨网=服务器中转
 *    （引擎在 lan-transfer.ts：presence→P2P→自动降级）
 *  - ai（对端=服务器本体）：中转支路——字节终点就是服务器，流式落盘，消息带路径
 *  - group（对端=多成员）：服务器存转——传一次，成员各取
 *  禁各通道各写一套上传（2026-11-22 灰屏事故=AI 侧曾整读 base64 另起炉灶）。
 */
import { getApiBaseUrl, getToken } from './api-client';

/** 共享传输内核：XHR 流式 POST（fetch 无上传进度事件），File 浏览器按块读盘不进 JS 内存 */
export function uploadFileStream(
  file: File,
  pathWithQuery: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<{ ok: boolean; path?: string; file_id?: string; name: string; size: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${getApiBaseUrl()}${pathWithQuery}`);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress?.(e.loaded, e.total);
    xhr.onload = () => (xhr.status < 400 ? resolve(JSON.parse(xhr.responseText)) : reject(new Error(`upload ${xhr.status}`)));
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(file);
  });
}

/** ai/group 支路：流式上传服务器磁盘 → 路径（消息携带，Agent/成员读盘） */
export function sendFileToAgent(
  file: File,
  onProgress?: (loaded: number, total: number) => void,
): Promise<{ ok: boolean; path: string; name: string; size: number }> {
  return uploadFileStream(file, `/api/files/upload?name=${encodeURIComponent(file.name)}`, onProgress) as any;
}
