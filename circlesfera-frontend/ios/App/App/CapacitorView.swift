import SwiftUI
import Capacitor

// The app's bridge view controller: MainViewController registers the app's
// own plugins (PhotoLibraryPlugin.swift) when the bridge loads.
public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
