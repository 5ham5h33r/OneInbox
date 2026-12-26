package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// Vault keeps small files encrypted with a key that the Android side holds in the Keystore.
type Vault struct {
	dir  string
	aead cipher.AEAD
}

func NewVault(dir string, key []byte) (*Vault, error) {
	if len(key) != 32 {
		return nil, errors.New("the storage key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Vault{dir: dir, aead: aead}, nil
}

func (v *Vault) path(name string) string { return filepath.Join(v.dir, name+".enc") }

func (v *Vault) Save(name string, value any) error {
	plain, err := json.Marshal(value)
	if err != nil {
		return err
	}
	nonce := make([]byte, v.aead.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return err
	}
	sealed := v.aead.Seal(nonce, nonce, plain, []byte(name))
	tmp, err := os.CreateTemp(v.dir, name+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(sealed); err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), v.path(name))
}

// Load returns false when there is nothing usable saved.
func (v *Vault) Load(name string, into any) (bool, error) {
	sealed, err := os.ReadFile(v.path(name))
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	n := v.aead.NonceSize()
	if len(sealed) < n {
		return false, errors.New(name + " is damaged")
	}
	plain, err := v.aead.Open(nil, sealed[:n], sealed[n:], []byte(name))
	if err != nil {
		return false, errors.New(name + " can't be unlocked")
	}
	return true, json.Unmarshal(plain, into)
}

func (v *Vault) Delete(name string) error {
	err := os.Remove(v.path(name))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
