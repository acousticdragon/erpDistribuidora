//go:build windows

package main

import (
	"crypto/rand"
	"net"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32      = syscall.NewLazyDLL("user32.dll")
	msgBoxW     = user32.NewProc("MessageBoxW")
	shell32     = syscall.NewLazyDLL("shell32.dll")
	shellExecW  = shell32.NewProc("ShellExecuteW")
	kernel32    = syscall.NewLazyDLL("kernel32.dll")
	createMutex = kernel32.NewProc("CreateMutexW")
)

const createNoWindow = 0x08000000

func msg(title, text string, flags uintptr) int {
	t, _ := syscall.UTF16PtrFromString(text)
	c, _ := syscall.UTF16PtrFromString(title)
	r, _, _ := msgBoxW.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), flags|0x10000) // 0x10000 = al frente
	return int(r)
}
func info(text string)  { msg("ERP Distribuidora", text, 0x40) }
func fatal(text string) { msg("ERP Distribuidora - Error", text, 0x10); os.Exit(1) }

// Direcciones IPv4 de esta computadora en la red local (las que sirven para entrar desde el celular u otra PC).
func lanURLs(port string) []string {
	var out []string
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok {
				if ip := ipn.IP.To4(); ip != nil && !ip.IsLinkLocalUnicast() {
					out = append(out, "http://"+ip.String()+":"+port)
				}
			}
		}
	}
	return out
}

func openURL(u string) {
	v, _ := syscall.UTF16PtrFromString("open")
	f, _ := syscall.UTF16PtrFromString(u)
	shellExecW.Call(0, uintptr(unsafe.Pointer(v)), uintptr(unsafe.Pointer(f)), 0, 0, 1)
}

func healthy(port string) bool {
	c := http.Client{Timeout: 1500 * time.Millisecond}
	r, err := c.Get("http://127.0.0.1:" + port + "/api/health")
	if err != nil {
		return false
	}
	r.Body.Close()
	return r.StatusCode == 200
}

// Lee un archivo de configuración KEY=VALUE.
func readCfg(p string) map[string]string {
	m := map[string]string{}
	b, err := os.ReadFile(p)
	if err != nil {
		return m
	}
	for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		if i := strings.Index(l, "="); i > 0 && !strings.HasPrefix(strings.TrimSpace(l), "#") {
			m[strings.TrimSpace(l[:i])] = strings.TrimSpace(l[i+1:])
		}
	}
	return m
}

func run(node, dir string, env []string, args ...string) (*exec.Cmd, error) {
	cmd := exec.Command(node, args...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	return cmd, cmd.Start()
}

func main() {
	exe, _ := os.Executable()
	root := filepath.Dir(exe)
	name, _ := syscall.UTF16PtrFromString("Local\\ERPDistribuidoraLauncher")
	_, _, e := createMutex.Call(0, 1, uintptr(unsafe.Pointer(name)))
	already := e == syscall.ERROR_ALREADY_EXISTS

	node := filepath.Join(root, "runtime", "node.exe")
	backend := filepath.Join(root, "app", "backend")
	web := filepath.Join(root, "app", "web", "dist")
	data := filepath.Join(root, "datos")
	if _, err := os.Stat(node); err != nil { // el runtime puede venir partido en node.part00, node.part01...
		var all []byte
		for i := 0; i < 20; i++ {
			b, e := os.ReadFile(filepath.Join(root, "runtime", fmt.Sprintf("node.part%02d", i)))
			if e != nil {
				break
			}
			all = append(all, b...)
		}
		if len(all) > 0 {
			os.WriteFile(node, all, 0o755)
		}
	}
	if _, err := os.Stat(node); err != nil {
		fatal("Falta la carpeta \"runtime\" junto al programa. Copiá la carpeta completa, no solo el .exe.")
	}
	if _, err := os.Stat(filepath.Join(backend, "dist", "main.js")); err != nil {
		fatal("Faltan archivos del sistema (carpeta \"app\"). Volvé a copiar la carpeta completa.")
	}
	os.MkdirAll(filepath.Join(data, "respaldos"), 0o755)

	// Configuración propia en datos\config.txt (se crea la primera vez; sobrevive a las actualizaciones).
	cfgPath := filepath.Join(data, "config.txt")
	cfg := readCfg(cfgPath)
	first := false
	if cfg["JWT_SECRET"] == "" {
		b := make([]byte, 32)
		rand.Read(b)
		cfg["JWT_SECRET"] = hex.EncodeToString(b)
		if cfg["PORT"] == "" {
			cfg["PORT"] = "3000"
		}
		if cfg["COMPANY_NAME"] == "" {
			cfg["COMPANY_NAME"] = "Mi distribuidora"
		}
		txt := "# Configuracion del sistema. Podes cambiar el nombre de la empresa o el puerto (reiniciar el programa despues).\r\n" +
			"COMPANY_NAME=" + cfg["COMPANY_NAME"] + "\r\nPORT=" + cfg["PORT"] + "\r\nJWT_SECRET=" + cfg["JWT_SECRET"] + "\r\n"
		os.WriteFile(cfgPath, []byte(txt), 0o600)
		first = true
	}
	port := cfg["PORT"]
	if port == "" {
		port = "3000"
	}
	url := "http://localhost:" + port

	if already || healthy(port) {
		openURL(url) // ya estaba corriendo: solo abre el navegador
		return
	}

	env := append(os.Environ(),
		"NODE_ENV=production",
		"DATABASE_URL=pglite://"+filepath.ToSlash(filepath.Join(data, "base")),
		"JWT_SECRET="+cfg["JWT_SECRET"],
		"PORT="+port,
		"COMPANY_NAME="+cfg["COMPANY_NAME"],
		"BACKUP_DIR="+filepath.Join(data, "respaldos"),
		"BACKUP_KEEP=14",
		"WEB_DIST="+web,
	)

	if _, err := os.Stat(filepath.Join(data, "base")); err != nil || first {
		// Primera vez: crea la empresa y el usuario "admin" (clave "admin", se puede cambiar desde el sistema).
		senv := append(env, "ADMIN_USERNAME=admin", "ADMIN_PASSWORD=admin")
		cmd, err := run(node, backend, senv, filepath.Join("dist", "db", "seed-cli.js"))
		if err == nil {
			done := make(chan error, 1)
			go func() { done <- cmd.Wait() }()
			select {
			case <-done:
			case <-time.After(120 * time.Second):
				cmd.Process.Kill()
			}
		}
	}

	srv, err := run(node, backend, env, filepath.Join("dist", "main.js"))
	if err != nil {
		fatal("No se pudo iniciar el sistema: " + err.Error())
	}
	exited := make(chan struct{})
	go func() { srv.Wait(); close(exited) }()

	ok := false
	for i := 0; i < 90; i++ {
		select {
		case <-exited:
			fatal("El sistema se cerró al iniciar. Puede que el puerto " + port + " esté ocupado por otro programa, o que el sistema ya esté abierto desde otra copia.")
		default:
		}
		if healthy(port) {
			ok = true
			break
		}
		time.Sleep(time.Second)
	}
	if !ok {
		srv.Process.Kill()
		fatal("El sistema tardó demasiado en iniciar.")
	}
	openURL(url)

	// Abre el puerto en el Firewall de Windows (solo funciona si el programa se ejecutó como administrador; si no, se avisa).
	fw := exec.Command("netsh", "advfirewall", "firewall", "add", "rule", "name=ERP Distribuidora", "dir=in", "action=allow", "protocol=TCP", "localport="+port, "profile=private")
	fw.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	fwOut, fwErr := fw.CombinedOutput()
	_ = fwOut
	lan := lanURLs(port)
	var lanTxt string
	if len(lan) > 0 {
		lanTxt = "\n\nPara entrar desde otra PC o el celular (misma red wifi):\n  " + strings.Join(lan, "\n  ")
		if fwErr != nil {
			lanTxt += "\n(Si no abre desde otro equipo: cerrá el programa y abrilo con clic derecho > Ejecutar como administrador, una sola vez, para habilitar el acceso en la red.)"
		}
		os.WriteFile(filepath.Join(data, "direcciones.txt"), []byte("Desde esta PC: "+url+"\r\nDesde otros equipos de la red:\r\n"+strings.Join(lan, "\r\n")+"\r\n"), 0o644)
	}
	go func() { <-exited; msg("ERP Distribuidora", "El sistema se detuvo inesperadamente. Volvé a abrir el programa.", 0x10); os.Exit(1) }()
	text := "El sistema está funcionando en " + url + lanTxt + "\n\nDejá esta ventana abierta mientras lo usen.\nPresioná Aceptar solo cuando quieras CERRAR el sistema."
	if first {
		text = "Primera vez: el usuario es  admin  y la clave es  admin.\nEntrá y cambiala desde Configuración → Usuarios → Editar.\n\n" + text
	}
	for {
		msg("ERP Distribuidora - en funcionamiento", text, 0x40)
		if msg("ERP Distribuidora", "¿Cerrar el sistema? Nadie va a poder usarlo hasta que lo vuelvas a abrir.", 0x24) == 6 { // Sí
			break
		}
	}
	srv.Process.Kill()
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
	}
}
