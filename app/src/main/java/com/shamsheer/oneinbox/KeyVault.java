package com.shamsheer.oneinbox;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Holds the key that locks the saved Google session. The key itself is stored locked by a second
 * key inside the Android Keystore, which can't be copied off the phone.
 */
final class KeyVault {
    private static final String ALIAS = "oneinbox";
    private static final String STORE = "AndroidKeyStore";
    private static final String CIPHER = "AES/GCM/NoPadding";

    private KeyVault() {}

    static synchronized byte[] dataKey(Context context) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences("vault", Context.MODE_PRIVATE);
        String locked = prefs.getString("key", null);
        if (locked != null) {
            try {
                byte[] all = Base64.decode(locked, Base64.NO_WRAP);
                Cipher cipher = Cipher.getInstance(CIPHER);
                cipher.init(Cipher.DECRYPT_MODE, keystoreKey(), new GCMParameterSpec(128, all, 0, 12));
                return cipher.doFinal(all, 12, all.length - 12);
            } catch (GeneralSecurityException | IllegalArgumentException e) {
                // Happens if the Keystore was wiped. The old session can't be opened any more,
                // so make a new key; the app then asks to sign in again.
                Log.w("OneInbox", "The saved key can't be opened, making a new one");
            }
        }
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, keystoreKey());
        byte[] iv = cipher.getIV();
        byte[] sealed = cipher.doFinal(key);
        byte[] all = new byte[iv.length + sealed.length];
        System.arraycopy(iv, 0, all, 0, iv.length);
        System.arraycopy(sealed, 0, all, iv.length, sealed.length);
        if (!prefs.edit().putString("key", Base64.encodeToString(all, Base64.NO_WRAP)).commit()) {
            throw new IllegalStateException("couldn't save the key");
        }
        return key;
    }

    private static SecretKey keystoreKey() throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        if (store.getKey(ALIAS, null) instanceof SecretKey) {
            return (SecretKey) store.getKey(ALIAS, null);
        }
        KeyGenerator maker = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        maker.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return maker.generateKey();
    }
}
