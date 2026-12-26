package main

import (
	"regexp"
	"strings"
)

// Category is what kind of sender a chat belongs to.
type Category string

const (
	Personal      Category = "personal"
	Promotional   Category = "P"
	Service       Category = "S"
	Transactional Category = "T"
	Government    Category = "G"
	Business      Category = "business" // a business sender with no TRAI suffix
)

// TRAI headers look like AX-HDFCBK-S: two letters for operator and circle, the
// registered header, then the message type. The operator prefix and the header are
// matched loosely because operators do not all format them the same way.
var traiHeader = regexp.MustCompile(`^[A-Z0-9]{2}-[A-Z0-9 _.&]{1,15}-([PSTG])$`)

var phoneNumber = regexp.MustCompile(`^\+?[0-9]{7,15}$`)

func cleanAddress(s string) string {
	s = strings.TrimSpace(s)
	// Some phones show a non-breaking or en dash.
	s = strings.NewReplacer("\u2010", "-", "\u2011", "-", "\u2013", "-", "\u00a0", " ", "\u200e", "", "\u202a", "", "\u202c", "").Replace(s)
	return s
}

// Classify sorts one sender address.
func Classify(address string) Category {
	a := strings.ToUpper(cleanAddress(address))
	if m := traiHeader.FindStringSubmatch(a); m != nil {
		return Category(m[1])
	}
	digits := strings.NewReplacer(" ", "", "-", "", "(", "", ")", "", ".", "").Replace(a)
	if digits == "" || strings.Contains(a, "@") || phoneNumber.MatchString(digits) {
		return Personal
	}
	return Business // short codes and names such as "VERIFY"
}

// ClassifyChat sorts a chat. Groups are always personal. A saved contact with a real phone
// number stays personal; names are only checked for a TRAI header, never treated as addresses.
func ClassifyChat(group bool, addresses, names []string) Category {
	if group {
		return Personal
	}
	best := Personal
	for _, a := range addresses {
		switch c := Classify(a); c {
		case Personal:
		case Business:
			best = Business
		default:
			return c
		}
	}
	for _, n := range names {
		if m := traiHeader.FindStringSubmatch(strings.ToUpper(cleanAddress(n))); m != nil {
			return Category(m[1])
		}
	}
	return best
}
