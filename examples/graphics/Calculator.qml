// A standalone Qt Quick application. It runs in the ARM64 Linux guest.
import QtQuick

Window {
    id: app
    width: Screen.width
    height: Screen.height
    visibility: Window.FullScreen
    color: "#14232e"
    title: "Desk calculator"

    property string entry: "0"
    property string operation: ""
    property string history: "READY"
    property real left: 0
    property bool replace: true
    property bool entered: false
    property bool problem: false
    readonly property var labels: ["AC", "+/−", "%", "÷",
                                   "7", "8", "9", "×",
                                   "4", "5", "6", "−",
                                   "1", "2", "3", "+",
                                   "DEL", "0", ".", "="]

    function reset() {
        entry = "0"
        left = 0
        operation = ""
        history = "READY"
        replace = true
        entered = false
        problem = false
    }
    function result(n) {
        if (!isFinite(n)) {
            reset()
            problem = true
            entry = "Error"
            history = "CHECK INPUT"
            return
        }
        const rounded = Number(n.toPrecision(10))
        entry = Math.abs(rounded) >= 1e10 ? rounded.toExponential() : String(rounded)
        replace = true
    }
    function input(s) {
        if (problem || s === "AC") reset()
        if (s === "AC") return
        if (/^[0-9.]$/.test(s)) {
            if (replace && !operation) history = "READY"
            let next = replace ? "0" : entry
            replace = false
            entered = true
            if (s === "." && next.indexOf(".") >= 0) return
            if (next.replace(/[-.]/g, "").length >= 10) return
            if (s !== "." && (next === "0" || next === "-0"))
                next = next.slice(0, -1)
            entry = next + s
            return
        }
        if (s === "DEL") {
            if (!replace) {
                const next = entry.slice(0, -1)
                entry = next === "" || next === "-" ? "0" : next
            }
            return
        }
        if (s === "+/−") {
            if (replace && operation && !entered) entry = "0"
            entry = entry.startsWith("-") ? entry.slice(1) : "-" + entry
            replace = entry.includes("e")
            entered = true
            return
        }
        const right = Number(entry)
        if (s === "%") {
            result((operation === "+" || operation === "−") ? left * right / 100 : right / 100)
            entered = !problem
            return
        }
        if (operation && entered) {
            history = left + " " + operation + " " + right
            switch (operation) {
                case "+": result(left + right); break
                case "−": result(left - right); break
                case "×": result(left * right); break
                case "÷": result(left / right); break
            }
            if (problem) return
        }
        left = Number(entry)
        operation = s === "=" ? "" : s
        if (operation) history = entry + " " + operation
        replace = true
        entered = false
    }

    // Let linuxfb flush the backing store before requesting a host read.
    // Expose the same result to the screen reader in the outer page.
    function report() { console.log("display=" + entry) }
    onFrameSwapped: Qt.callLater(app.report)

    Item {
        anchors.fill: parent
        focus: true
        Keys.onPressed: event => {
            let value = ""
            switch (event.key) {
                case Qt.Key_Plus: value = "+"; break
                case Qt.Key_Minus: value = "−"; break
                case Qt.Key_Asterisk: value = "×"; break
                case Qt.Key_Slash: value = "÷"; break
                case Qt.Key_C: value = "AC"; break
                case Qt.Key_Backspace: value = "DEL"; break
                case Qt.Key_Comma:
                case Qt.Key_Period: value = "."; break
                case Qt.Key_Equal:
                case Qt.Key_Return:
                case Qt.Key_Enter: value = "="; break
            }
            if (event.key >= Qt.Key_0 && event.key <= Qt.Key_9)
                value = String(event.key - Qt.Key_0)
            if (value) {
                app.input(value)
                event.accepted = true
            }
        }

        Item {
            id: readout
            width: parent.width * 0.4
            height: parent.height
            Repeater {
                model: ["DESK  /  CALC", app.history, app.entry, "10 DIGITS"]
                Text {
                    required property int index
                    required property string modelData
                    text: modelData
                    x: parent.width * 0.09
                    y: parent.height * [0.08, 0.31, 0.46, 0.83][index]
                    width: parent.width * 0.82
                    height: parent.height * (index === 2 ? 0.23 : 0.1)
                    horizontalAlignment: index === 1 || index === 2 ? Text.AlignRight : Text.AlignLeft
                    verticalAlignment: Text.AlignVCenter
                    color: index === 2 ? (app.problem ? "#ff8e69" : "#f7fbfa") :
                           index === 0 ? "#57dbc0" : "#aec5cd"
                    font.family: "DejaVu Sans"
                    font.pixelSize: parent.height * [0.047, 0.066, 0.15, 0.043][index]
                    font.bold: index === 0 || index === 2
                    minimumPixelSize: 8
                    fontSizeMode: Text.Fit
                }
            }
        }

        Grid {
            anchors.left: readout.right
            width: parent.width - readout.width
            height: parent.height
            columns: 4
            Repeater {
                model: app.labels
                Item {
                    required property int index
                    required property string modelData
                    width: parent.width / 4
                    height: parent.height / 5
                    Rectangle {
                        anchors.fill: parent
                        anchors.margins: Math.max(2, app.height / 110)
                        radius: app.height / 38
                        color: pointer.pressed ? "#658b9a" :
                               index === 19 ? "#41dbbb" :
                               index % 4 === 3 ? "#235654" :
                               index < 3 || index === 16 ? "#344858" : "#243644"
                        Text {
                            anchors.centerIn: parent
                            text: modelData
                            font.family: "DejaVu Sans"
                            font.pixelSize: app.height * (modelData.length > 1 ? 0.06 : 0.083)
                            font.bold: true
                            color: index === 19 ? "#143039" : index === 0 ? "#ff987b" : "#eef6f6"
                        }
                        MouseArea {
                            id: pointer
                            anchors.fill: parent
                            onClicked: app.input(modelData)
                        }
                    }
                }
            }
        }
    }
}
