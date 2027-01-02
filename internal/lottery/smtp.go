package lottery

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

const (
	smtpConnectTimeout  = 10 * time.Second
	smtpIOTimeout       = 20 * time.Second
	smtpMaxMessageBytes = 256 << 10
)

// SMTPMailer sends short UTF-8 plain-text messages; useTLS=true selects implicit TLS
// (typically 465), false upgrades with STARTTLS when offered (typically 587/25).
type SMTPMailer struct {
	Dialer func(ctx context.Context, network, address string) (net.Conn, error)
}

func (m SMTPMailer) Send(ctx context.Context, cfg domain.LotteryInternalSettings, to, subject, body string) error {
	if !cfg.SMTPEnabled || strings.TrimSpace(cfg.SMTPHost) == "" || cfg.SMTPPort <= 0 || cfg.SMTPPort > 65535 {
		return errors.New("smtp_not_configured")
	}
	from := strings.TrimSpace(cfg.SMTPFrom)
	if from == "" {
		from = strings.TrimSpace(cfg.SMTPUsername)
	}
	if _, err := mail.ParseAddress(from); err != nil {
		return errors.New("smtp_from_invalid")
	}
	toAddr, err := mail.ParseAddress(to)
	if err != nil {
		return errors.New("smtp_recipient_invalid")
	}
	if len(body) > smtpMaxMessageBytes {
		return errors.New("smtp_message_too_large")
	}
	addr := net.JoinHostPort(strings.TrimSpace(cfg.SMTPHost), strconv.Itoa(cfg.SMTPPort))
	dialer := m.Dialer
	if dialer == nil {
		netDialer := &net.Dialer{Timeout: smtpConnectTimeout}
		dialer = netDialer.DialContext
	}
	conn, err := dialer(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("smtp_connect_failed: %w", err)
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(smtpIOTimeout))
	}
	defer conn.Close()
	if cfg.SMTPUseTLS {
		tlsConn := tls.Client(conn, &tls.Config{ServerName: strings.TrimSpace(cfg.SMTPHost), MinVersion: tls.VersionTLS12})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return fmt.Errorf("smtp_tls_failed: %w", err)
		}
		conn = tlsConn
	}
	client, err := smtp.NewClient(conn, strings.TrimSpace(cfg.SMTPHost))
	if err != nil {
		return fmt.Errorf("smtp_greeting_failed: %w", err)
	}
	defer client.Close()
	if !cfg.SMTPUseTLS {
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(&tls.Config{ServerName: strings.TrimSpace(cfg.SMTPHost), MinVersion: tls.VersionTLS12}); err != nil {
				return fmt.Errorf("smtp_starttls_failed: %w", err)
			}
		} else if strings.TrimSpace(cfg.SMTPHost) != "localhost" && strings.TrimSpace(cfg.SMTPHost) != "127.0.0.1" {
			return errors.New("smtp_starttls_unavailable")
		}
	}
	if strings.TrimSpace(cfg.SMTPUsername) != "" {
		auth := smtp.PlainAuth("", cfg.SMTPUsername, cfg.SMTPPassword, strings.TrimSpace(cfg.SMTPHost))
		if err := client.Auth(auth); err != nil {
			return fmt.Errorf("smtp_auth_failed: %w", err)
		}
	}
	if err := client.Mail(from); err != nil {
		return fmt.Errorf("smtp_sender_failed: %w", err)
	}
	if err := client.Rcpt(toAddr.Address); err != nil {
		return fmt.Errorf("smtp_recipient_failed: %w", err)
	}
	writer, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp_data_failed: %w", err)
	}
	raw := buildSMTPMessage(cfg, from, toAddr.Address, subject, body)
	if _, err := writer.Write(raw); err != nil {
		_ = writer.Close()
		return fmt.Errorf("smtp_write_failed: %w", err)
	}
	if err := writer.Close(); err != nil {
		return fmt.Errorf("smtp_commit_failed: %w", err)
	}
	if err := client.Quit(); err != nil {
		return fmt.Errorf("smtp_quit_failed: %w", err)
	}
	return nil
}

func buildSMTPMessage(cfg domain.LotteryInternalSettings, from, to, subject, body string) []byte {
	const nl = "\r\n"
	var b bytes.Buffer
	b.WriteString("From: ")
	fromName := strings.TrimSpace(cfg.SMTPFromName)
	if fromName != "" {
		b.WriteString(mime.QEncoding.Encode("UTF-8", fromName))
		b.WriteString(" ")
	}
	b.WriteString("<" + from + ">" + nl)
	b.WriteString("To: <" + to + ">" + nl)
	b.WriteString("Subject: " + mime.QEncoding.Encode("UTF-8", subject) + nl)
	b.WriteString("Date: " + time.Now().UTC().Format(time.RFC1123Z) + nl)
	b.WriteString("MIME-Version: 1.0" + nl)
	b.WriteString("Content-Type: text/plain; charset=UTF-8" + nl)
	b.WriteString("Content-Transfer-Encoding: base64" + nl + nl)
	for len(body) > 0 {
		n := 57
		if len(body) < n {
			n = len(body)
		}
		b.WriteString(base64.StdEncoding.EncodeToString([]byte(body[:n])) + nl)
		body = body[n:]
	}
	return b.Bytes()
}
