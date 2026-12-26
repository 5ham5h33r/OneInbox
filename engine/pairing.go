package main

import (
	"context"
	"errors"
	"net"
	"time"

	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	"go.mau.fi/mautrix-gmessages/pkg/libgm/events"
)

// pairError turns libgm's errors into something a person can act on.
func pairError(err error) string {
	switch {
	case errors.Is(err, libgm.ErrNoDevicesFound):
		return "No phone was found on this Google account. In Google Messages, tap your profile picture, then Device pairing, and sign in with the same account."
	case errors.Is(err, libgm.ErrPhoneInactive), errors.Is(err, libgm.ErrPhoneNotFound):
		return "Google Messages hasn't connected to this account recently. Open Device pairing in Google Messages, then try again."
	case errors.Is(err, libgm.ErrPairingInitTimeout):
		return "Your phone didn't answer. Open Google Messages, keep it on screen, then try again."
	case errors.Is(err, libgm.ErrIncorrectEmoji):
		return "That was a different emoji. Try again and pick the one shown here."
	case errors.Is(err, libgm.ErrPairingCancelled):
		return "Pairing was cancelled in Google Messages."
	case errors.Is(err, libgm.ErrPairingTimeout), errors.Is(err, context.DeadlineExceeded):
		return "Pairing timed out. Please try again."
	case errors.Is(err, libgm.ErrPairingSuperseded):
		return "A newer pairing attempt replaced this one."
	case errors.Is(err, events.ErrAttestationRequired):
		return "Google asked for a security check that OneInbox doesn't do. Pairing isn't possible with this account right now."
	case errors.Is(err, events.ErrCallerNoPermission):
		return "Google doesn't allow this account to pair. Work, school and supervised accounts are often blocked."
	case errors.Is(err, events.ErrInvalidCredentials):
		return "Google didn't accept the sign-in. Please sign in again."
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return "Couldn't reach Google. Check your internet connection and try again."
	}
	return "Pairing didn't work. Please try again."
}

func (e *Engine) startPairing(run func(ctx context.Context, gen int)) {
	e.mu.Lock()
	if e.pairCancel != nil {
		e.pairCancel()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	e.pairCancel = cancel
	e.gen++
	gen := e.gen
	e.state.Pairing = Pairing{}
	e.state.Status = Status{Code: "pairing"}
	e.emitLocked("state", e.state)
	e.mu.Unlock()
	go func() {
		defer cancel()
		run(ctx, gen)
	}()
}

func (e *Engine) pairing(gen int, p Pairing) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if gen != e.gen {
		return false
	}
	e.state.Pairing = p
	if p.Error != "" {
		e.state.Status = Status{Code: "signed_out"}
	}
	e.emitLocked("state", e.state)
	return true
}

func (e *Engine) CancelPairing() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.state.Status.Code != "pairing" {
		return
	}
	if e.pairCancel != nil {
		e.pairCancel()
	}
	e.gen++
	e.state.Pairing = Pairing{}
	e.state.Status = Status{Code: "signed_out"}
	e.emitLocked("state", e.state)
}

// PairMock goes through the same screens as the real thing.
func (e *Engine) PairMock(delay time.Duration) error {
	if _, err := e.Backend(); err == nil {
		return errors.New("sign out first")
	}
	e.startPairing(func(ctx context.Context, gen int) {
		if !sleep(ctx, delay) || !e.pairing(gen, Pairing{Emoji: "🪁"}) || !sleep(ctx, 3*delay) || !e.stillPairing(gen) {
			return
		}
		e.use("mock", func(s Sink) Backend { return NewMock(s) }, true)
	})
	return nil
}

func (e *Engine) stillPairing(gen int) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return gen == e.gen
}

// PairGoogle pairs with the phone, using the cookies from the sign-in page.
func (e *Engine) PairGoogle(cookies map[string]string) error {
	if _, err := e.Backend(); err == nil {
		return errors.New("sign out first")
	}
	for _, name := range libgm.RequiredCookies {
		if cookies[name] == "" {
			return errors.New("the Google sign-in isn't finished")
		}
	}
	e.startPairing(func(ctx context.Context, gen int) {
		ad := libgm.NewAuthData()
		ad.SetCookies(cookies)
		cli := newClient(ad, e.net, e.log)
		cli.SetEventHandler(func(any) {})
		defer cli.Disconnect()
		fail := func(err error) {
			if ctx.Err() != nil && !errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return
			}
			e.log.Error().Err(err).Msg("Pairing failed")
			e.pairing(gen, Pairing{Error: pairError(err)})
		}
		if err := cli.FetchConfig(ctx); err != nil {
			fail(err)
			return
		}
		emoji, session, err := cli.StartGaiaPairing(ctx, ctx, nil)
		if err != nil {
			fail(err)
			return
		}
		if !e.pairing(gen, Pairing{Emoji: emoji}) {
			_ = cli.CancelGaiaPairing(context.WithoutCancel(ctx), session)
			return
		}
		if _, err = cli.FinishGaiaPairing(ctx, session); err != nil {
			if ctx.Err() != nil {
				_ = cli.CancelGaiaPairing(context.WithoutCancel(ctx), session)
			}
			fail(err)
			return
		}
		cli.Disconnect()
		// Give the phone a moment to save the pairing before connecting with it.
		if !sleep(ctx, 2*time.Second) || !e.stillPairing(gen) {
			return
		}
		if err = e.vault.Save("session", cli.AuthData); err != nil {
			fail(err)
			return
		}
		e.use("google", buildGoogle(cli.AuthData, e.net, e.log), true)
	})
	return nil
}
