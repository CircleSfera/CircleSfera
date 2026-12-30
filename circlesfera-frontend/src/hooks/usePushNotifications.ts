import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../services';
import { useAuthStore } from '../stores/authStore';
import {
  forgetNativePushToken,
  nativePushOff,
  rememberNativePushToken,
  setNativePushOff,
} from '../utils/nativePush';
import {
  browserPushWanted,
  forgetBrowserPush,
  noteBrowserPushSaved,
  setBrowserPushWanted,
  urlBase64ToUint8Array,
} from '../utils/pushServiceWorker';

// One at a time, whichever screen asks: one that failed would undo the
// subscription another had just saved. Two for the same person are one; for
// someone else it is done after, as the browser's subscription becomes theirs.
let saving: { account: string | null; done: Promise<void> } | null = null;
// Who the subscription was last saved for since the app was loaded.
let savedFor: string | null = null;

// Subscribes this browser and saves it for the person signed in (User.id).
function saveBrowserPush(account: string | null): Promise<void> {
  if (saving?.account === account) return saving.done;
  const before = saving?.done;
  const save = async () => {
    await before?.catch(() => undefined);
    const { pushManager } = await navigator.serviceWorker.ready;
    const held = await pushManager.getSubscription();
    const { data } = await api.get('/push/public-key');
    const subscription = await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(data.publicKey),
    });
    try {
      const { profile } = useAuthStore.getState();
      if ((profile?.userId ?? null) !== account) {
        throw new Error('Someone else is signed in now');
      }
      await api.post('/push/subscribe', subscription.toJSON());
      noteBrowserPushSaved();
      savedFor = account;
    } catch (error) {
      // One made here and not saved is undone, or the switch would show on
      // for notices that never come. One the browser had before stays.
      if (!held) await subscription.unsubscribe().catch(() => undefined);
      throw error;
    }
  };
  const mine = {
    account,
    done: save().finally(() => {
      if (saving === mine) saving = null;
    }),
  };
  saving = mine;
  return mine.done;
}

// What the phone says about notifications, in the browser's words: allowed,
// blocked, or not decided yet.
function nativePermission(receive: string): NotificationPermission {
  return receive === 'granted' || receive === 'denied' ? receive : 'default';
}

export function usePushNotifications() {
  const [isSupported, setIsSupported] = useState(false);
  const [permission, setPermission] =
    useState<NotificationPermission>('default');
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const isNative = Capacitor.isNativePlatform();
  // Push reaches the iOS app through Apple. The Android app has no push: on
  // Android it is the web app in the browser that receives it.
  const isAndroidApp = isNative && Capacitor.getPlatform() === 'android';
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const account = useAuthStore((state) => state.profile?.userId ?? null);

  const checkSubscription = useCallback(async () => {
    try {
      if (isNative) {
        // On while the phone allows it, unless the person turned it off here.
        const status = await PushNotifications.checkPermissions();
        setPermission(nativePermission(status.receive));
        setIsSubscribed(
          status.receive === 'granted' && !nativePushOff(account),
        );
      } else {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        setIsSubscribed(!!subscription);
      }
    } catch (error) {
      console.error('Error checking push subscription', error);
    }
  }, [account, isNative]);

  useEffect(() => {
    if (isAndroidApp) return;
    if (isNative) {
      setIsSupported(true);
      checkSubscription();

      // Setup native listeners
      // The Apple device token of this iPhone or iPad.
      PushNotifications.addListener('registration', (token) => {
        // Apple answers some time after register(). By then the person may
        // have turned push off or signed out: the phone is then taken off
        // again and the token is not sent.
        const { isAuthenticated: signedIn, profile } = useAuthStore.getState();
        if (!signedIn || nativePushOff(profile?.userId)) {
          PushNotifications.unregister().catch(() => undefined);
          return;
        }
        rememberNativePushToken(token.value);
        api
          .post('/push/subscribe-native', {
            token: token.value,
            platform: Capacitor.getPlatform(),
          })
          .catch(console.error);
        setIsSubscribed(true);
      });

      PushNotifications.addListener('registrationError', (error) => {
        console.error(`Error on registration: ${JSON.stringify(error)}`);
      });
    } else if ('serviceWorker' in navigator && 'PushManager' in window) {
      setIsSupported(true);
      setPermission(Notification.permission);
      checkSubscription();
    }
  }, [checkSubscription, isAndroidApp, isNative]);

  // Apple asks that the app register on every launch: the token can change,
  // and signing out took this phone off. Once a person is signed in on an
  // iPhone that allows push, the phone registers again, unless push was
  // turned off here.
  useEffect(() => {
    if (
      !isNative ||
      isAndroidApp ||
      !isAuthenticated ||
      nativePushOff(account)
    ) {
      return;
    }
    // Push turned off, or the person gone, while the phone was being asked:
    // nothing is registered.
    let cancelled = false;
    PushNotifications.checkPermissions()
      .then((status) =>
        status.receive === 'granted' && !cancelled && !nativePushOff(account)
          ? PushNotifications.register()
          : undefined,
      )
      .catch((error) => console.error('Error registering for push', error));
    return () => {
      cancelled = true;
    };
  }, [account, isAndroidApp, isAuthenticated, isNative]);

  // Signing out took this browser off too: it is subscribed again for a
  // person who had push on here, while the browser still allows it. One the
  // browser kept is saved again as well, once each time the app is loaded:
  // the server may have forgotten it.
  useEffect(() => {
    if (
      isNative ||
      !isAuthenticated ||
      !browserPushWanted(account) ||
      !('serviceWorker' in navigator && 'PushManager' in window) ||
      Notification.permission !== 'granted'
    ) {
      return;
    }
    const comeBack = async () => {
      const { pushManager } = await navigator.serviceWorker.ready;
      if (savedFor === account && (await pushManager.getSubscription())) return;
      await saveBrowserPush(account);
      setIsSubscribed(true);
    };
    comeBack().catch((error) =>
      console.error('Error subscribing to push again', error),
    );
  }, [account, isAuthenticated, isNative]);

  const subscribe = async () => {
    if (isAndroidApp) return false;
    setIsLoading(true);
    try {
      if (isNative) {
        let permStatus = await PushNotifications.checkPermissions();
        if (permStatus.receive === 'prompt') {
          permStatus = await PushNotifications.requestPermissions();
        }
        if (permStatus.receive !== 'granted') {
          setPermission(nativePermission(permStatus.receive));
          throw new Error('User denied native permissions');
        }
        setPermission('granted');
        setNativePushOff(account, false);
        await PushNotifications.register(); // This will trigger the 'registration' listener
        return true;
      } else {
        const permissionResult = await Notification.requestPermission();
        setPermission(permissionResult);

        if (permissionResult !== 'granted') {
          throw new Error('Permission not granted for web push notifications');
        }

        await saveBrowserPush(account);
        setBrowserPushWanted(account, true);
        setIsSubscribed(true);
        return true;
      }
    } catch (error) {
      console.error('Failed to subscribe to push notifications', error);
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const unsubscribe = async () => {
    setIsLoading(true);
    try {
      if (isNative) {
        setNativePushOff(account, true);
        await forgetNativePushToken();
        setIsSubscribed(false);
        return true;
      } else {
        setBrowserPushWanted(account, false);
        if (!(await forgetBrowserPush())) {
          throw new Error('The browser kept its push subscription');
        }
        setIsSubscribed(false);
        return true;
      }
    } catch (error) {
      console.error('Failed to unsubscribe', error);
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  return {
    isSupported,
    isAndroidApp,
    permission,
    isSubscribed,
    loading: isLoading,
    requestPermission: subscribe,
    unsubscribeUser: unsubscribe,
    hasServiceWorker: true, // For NotificationsSettings compatibility
  };
}
