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

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');

  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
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

        const registration = await navigator.serviceWorker.ready;
        const { data } = await api.get('/push/public-key');
        const vapidPublicKey = data.publicKey;
        const convertedVapidKey = urlBase64ToUint8Array(vapidPublicKey);

        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: convertedVapidKey,
        });

        try {
          await api.post('/push/subscribe', subscription.toJSON());
        } catch (error) {
          // The browser holds one subscription, whoever is signed in, and the
          // switch shows it: one that was not saved is undone, or the switch
          // would show on for notices that never come.
          await subscription.unsubscribe().catch(() => undefined);
          setIsSubscribed(false);
          throw error;
        }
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
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();

        if (subscription) {
          const endpoint = subscription.endpoint;
          await subscription.unsubscribe();
          await api.delete(
            `/push/unsubscribe?endpoint=${encodeURIComponent(endpoint)}`,
          );
          setIsSubscribed(false);
        }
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
