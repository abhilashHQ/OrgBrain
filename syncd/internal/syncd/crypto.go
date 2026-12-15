package syncd

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"errors"
)

func credentialCipher(encoded string) (cipher.AEAD, error) {
	key, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(key) != 32 {
		return nil, errors.New("ORGBRAIN_SECRET_KEY must be 32 bytes encoded in base64")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	// Seal prefixes a fresh 96-bit nonce. The connection ID binds the ciphertext to its row.
	return cipher.NewGCMWithRandomNonce(block)
}
