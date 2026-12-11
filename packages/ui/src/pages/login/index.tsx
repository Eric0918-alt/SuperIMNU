// 内蒙古师范大学统一身份认证登录：应用内微信扫码（主路径）+ 原生 WKWebView 网页登录（支持手机/邮箱验证码及滑块）。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { LoginStep } from '../../types.ts';
import { ctx, hasCap, state, loginDone } from '../../app/context.ts';
import { toast } from '../../app/toast.ts';
import { SYNC_TOAST, syncAll } from '../../app/syncResult.ts';
import { Banner, Button, Icon, Spinner, openSheet } from '../../components/index.ts';
import { adoptCss } from './css.ts';
import { classify } from './errors.ts';
import type { LoginRoute } from './logic.ts';
import sharedCss from './shared.css' with { type: 'text' };
import css from './login.css' with { type: 'text' };

adoptCss('pages-b', sharedCss as string);
adoptCss('login', css as string);

export interface LoginOptions { route?: LoginRoute; username?: string; reason?: 'expired' | null }

let current: { close(v?: 'success'): void; result: Promise<'success' | undefined> } | null = null;

const cancelFlow = () => {
  try { void Promise.resolve(ctx.app.auth.cancel()).catch(() => {}); } catch { /* ignore */ }
};

export function openLogin(o: LoginOptions = {}): Promise<'success' | undefined> {
  if (current) return current.result;
  const h = openSheet<'success'>({
    title: '登录内师大教务',
    label: '登录内蒙古师范大学统一身份认证',
    content: close => <LoginForm opts={o} close={close} />,
  });
  current = h;
  void h.result.then(v => {
    current = null;
    if (v !== 'success') cancelFlow();
  });
  return h.result;
}

function LoginForm({ opts, close }: { opts: LoginOptions; close(v?: 'success'): void }) {
  const st = state.value;
  const canWebLogin = hasCap('web-login') && typeof ctx.app.auth.webLogin === 'function';
  const [qrState, setQrState] = useState<'loading' | 'ready' | 'expired' | 'verifying' | 'error'>('loading');
  const [qrSeq, setQrSeq] = useState(0);
  const [qrImg, setQrImg] = useState<string>('');
  const [qrErr, setQrErr] = useState<string>('');
  const [webBusy, setWebBusy] = useState(false);
  const shortIdRef = useRef<string>('');
  const aliveRef = useRef(true);
  const finishedRef = useRef(false);

  const step: LoginStep = st.login;
  const isVerifying = qrState === 'verifying' || (qrState === 'ready' && step.step === 'verifying');

  function complete(username?: string) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    close('success');
    loginDone.value++;
    toast('登录成功，正在同步课表与成绩…', { kind: 'ok', key: SYNC_TOAST });
    void syncAll(e => '登录成功，但同步未完成：' + classify(e).text, true, username);
  }

  async function loadQr() {
    if (typeof ctx.app.auth.qrStart !== 'function') {
      setQrState('error');
      setQrErr('当前环境不支持应用内二维码，请使用下方网页登录');
      return;
    }
    setQrState('loading');
    setQrErr('');
    shortIdRef.current = '';
    try {
      const res = await ctx.app.auth.qrStart();
      if (!aliveRef.current) return;
      shortIdRef.current = res.shortId;
      setQrImg(res.imageData);
      setQrState('ready');
      setQrSeq(n => n + 1);
    } catch (e) {
      if (!aliveRef.current) return;
      setQrState('error');
      setQrErr(classify(e).text);
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    void loadQr();
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    const activeShortId = shortIdRef.current;
    if (qrState !== 'ready' || !activeShortId || typeof ctx.app.auth.qrPoll !== 'function') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pollOnce = async () => {
      if (cancelled || !aliveRef.current || shortIdRef.current !== activeShortId) return;
      try {
        const res = await ctx.app.auth.qrPoll!(activeShortId);
        if (cancelled || !aliveRef.current || shortIdRef.current !== activeShortId) return;
        if (res === 'pending') {
          timer = setTimeout(() => { void pollOnce(); }, 2000);
          return;
        }
        if (res === 'expired') {
          setQrState('expired');
          return;
        }
        if (res.step === 'success') {
          complete(res.username);
        } else if (res.step === 'error') {
          setQrState('error');
          setQrErr(res.error.message);
        } else if (res.step === 'idle' && !finishedRef.current) {
          setQrState('expired');
        }
      } catch (e) {
        if (!cancelled && aliveRef.current && shortIdRef.current === activeShortId) {
          setQrState('error');
          setQrErr(classify(e).text);
        }
      }
    };

    timer = setTimeout(() => { void pollOnce(); }, 1500);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [qrState, qrSeq]);

  async function startWebLogin() {
    if (!ctx.app.auth.webLogin || webBusy) return;
    setWebBusy(true);
    try {
      const res = await ctx.app.auth.webLogin();
      if (!aliveRef.current) return;
      if (res.step === 'success') {
        complete(res.username);
      } else if (res.step === 'error') {
        toast(res.error.message, { kind: 'error' });
      }
    } catch (e) {
      if (aliveRef.current) toast(classify(e).text, { kind: 'error' });
    } finally {
      if (aliveRef.current) setWebBusy(false);
    }
  }

  return (
    <div class="login-form stack">
      {opts.reason === 'expired' && (
        <Banner kind="warn" title="登录已过期">
          请重新扫码或通过网页验证刷新教务会话。
        </Banner>
      )}
      {qrState === 'error' && (
        <Banner kind="error" title="登录未成功">{qrErr || (step.step === 'error' ? step.error.message : '请重新获取二维码或使用网页登录')}</Banner>
      )}

      <div class="imnu-qr-box">
        {qrState === 'loading' && (
          <div class="imnu-qr-placeholder">
            <Spinner size={24} />
            <span class="t-footnote ink2">正在加载微信登录二维码…</span>
          </div>
        )}
        {isVerifying && (
          <div class="imnu-qr-placeholder">
            <Spinner size={24} />
            <p class="t-callout">扫码成功，正在登录教务系统…</p>
            <span class="t-footnote ink2">正在建立加密会话并验证学号信息</span>
          </div>
        )}
        {qrState === 'ready' && !isVerifying && qrImg && (
          <>
            <img class="imnu-qr-img" src={qrImg} alt="内蒙古师范大学统一身份认证微信登录二维码" />
            <p class="t-callout">请使用<strong>微信 / 企业微信</strong>扫一扫登录</p>
            <p class="t-footnote ink2">扫码确认后将自动同步课表、成绩与考试</p>
          </>
        )}
        {qrState === 'expired' && (
          <div class="imnu-qr-placeholder">
            <p class="t-callout">二维码已过期</p>
            <Button size="sm" variant="primary" icon="sync" onClick={() => void loadQr()}>刷新二维码</Button>
          </div>
        )}
        {qrState === 'error' && (
          <div class="imnu-qr-placeholder">
            <p class="t-footnote ink2">{qrErr || '二维码加载失败'}</p>
            <Button size="sm" icon="sync" onClick={() => void loadQr()}>重新获取</Button>
          </div>
        )}
      </div>

      <div class="imnu-login-actions stack">
        {canWebLogin && (
          <Button variant="secondary" icon="globe" loading={webBusy} onClick={() => void startWebLogin()}>
            打开网页登录（支持手机 / 邮箱验证码）
          </Button>
        )}
        <div class="actions">
          <Button onClick={() => close()}>取消</Button>
          {qrState === 'ready' && !isVerifying && (
            <Button variant="plain" icon="sync" onClick={() => void loadQr()}>刷新二维码</Button>
          )}
        </div>
      </div>

      <p class="t-caption ink3 login-privacy">
        <Icon name="lock" size="sm" /> 会话仅通过系统钥匙串与 AES-256-GCM 加密保存在本机，不经过第三方服务器。
      </p>
    </div>
  );
}
