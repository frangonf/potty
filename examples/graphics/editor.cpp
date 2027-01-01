// Drafts is a real Qt Widgets application for the disposable ARM64 guest.
#include <QApplication>
#include <QCloseEvent>
#include <QFile>
#include <QInputDialog>
#include <QMainWindow>
#include <QMdiArea>
#include <QMdiSubWindow>
#include <QMenuBar>
#include <QMessageBox>
#include <QPainter>
#include <QPlainTextEdit>
#include <QSaveFile>
#include <QScreen>
#include <QStatusBar>
#include <QTimer>
#include <QToolBar>
#include <cstdio>

static QString fileName(int id) {
  return id == 1 ? "field.txt" : QString("draft-%1.txt").arg(id);
}

class Document : public QPlainTextEdit {
public:
  const int id;

  explicit Document(int id) : id(id) {
    setWindowTitle(fileName(id) + "[*]");
    setFont(QFont("DejaVu Sans Mono", 11));
    document()->setDocumentMargin(14);
    connect(this, &QPlainTextEdit::modificationChanged, this, &QWidget::setWindowModified);
  }

  bool save() {
    QSaveFile file("/tmp/" + fileName(id));
    const auto text = toPlainText().toUtf8();
    if (!file.open(QIODevice::WriteOnly) || file.write(text) != text.size() || !file.commit()) {
      QMessageBox::warning(this, "Save failed", file.errorString());
      return false;
    }
    document()->setModified(false);
    return true;
  }

  bool load() {
    QFile file("/tmp/" + fileName(id));
    if (!file.open(QIODevice::ReadOnly)) {
      QMessageBox::warning(this, "Cannot open", file.errorString());
      return false;
    }
    setPlainText(QString::fromUtf8(file.readAll()));
    return true;
  }

protected:
  void closeEvent(QCloseEvent *event) override {
    if (!document()->isModified()) return;
    auto answer = QMessageBox::question(
        this, "Close document", "Save changes to " + fileName(id) + "?",
        QMessageBox::Save | QMessageBox::Discard | QMessageBox::Cancel, QMessageBox::Cancel);
    if (answer == QMessageBox::Cancel || (answer == QMessageBox::Save && !save()))
      event->ignore();
  }
};

class Desk : public QMainWindow {
  QMdiArea *area = new QMdiArea(this);
  QTimer frame;
  int last = 0;

  Document *current() const {
    auto *window = area->currentSubWindow();
    return window ? static_cast<Document *>(window->widget()) : nullptr;
  }

  void updateStatus() {
    auto *page = current();
    if (!page) {
      statusBar()->showMessage("Choose New to start a document");
      return;
    }
    const auto cursor = page->textCursor();
    statusBar()->showMessage(QString("%1   ·   Line %2, column %3   ·   %4   ·   Guest only")
        .arg(fileName(page->id)).arg(cursor.blockNumber()+1).arg(cursor.positionInBlock()+1)
        .arg(page->document()->isModified() ? "Modified" : "Saved"));
  }

  void open(int id = 0) {
    if (area->subWindowList().size() >= 6) {
      QMessageBox::information(this, "Drafts", "Close a document before opening another.");
      return;
    }
    if (!id && last == 100) {
      QMessageBox::information(this, "Drafts", "This session already has 100 files.");
      return;
    }
    auto *page = new Document(id ? id : ++last);
    if (id && !page->load()) {
      delete page;
      return;
    }
    if (!id) {
      if (page->id == 1)
        page->setPlainText("Notes from the ridge\n\n"
                           "The fog lifted just before sunrise.\n"
                           "Two foxes crossed the trail under the pines.\n\n"
                           "Next walk\n"
                           "  - Map the path down to the creek\n"
                           "  - Check the bridge after the rain");
      if (!page->save()) {
        --last;
        delete page;
        return;
      }
    }
    auto *window = area->addSubWindow(page);
    window->setAttribute(Qt::WA_DeleteOnClose);
    connect(page, &QPlainTextEdit::cursorPositionChanged, this, &Desk::updateStatus);
    connect(page, &QPlainTextEdit::modificationChanged, this, &Desk::updateStatus);
    window->show();
    area->tileSubWindows();
    page->setFocus();
    updateStatus();
  }

  void reopen() {
    // Limit choices to files this process created in its guest /tmp.
    QStringList names;
    for (int id = 1; id <= last; ++id) names << fileName(id);
    const auto name = QInputDialog::getItem(this, "Open", "Saved document", names, 0, false);
    if (name.isEmpty()) return;
    const int id = names.indexOf(name) + 1;
    for (auto *window : area->subWindowList()) {
      if (static_cast<Document *>(window->widget())->id != id) continue;
      area->setActiveSubWindow(window);
      window->showNormal();
      window->widget()->setFocus();
      return;
    }
    open(id);
  }

  void find() {
    auto *page = current();
    if (!page) return;
    const auto text = QInputDialog::getText(this, "Find", "Find in " + fileName(page->id));
    if (text.isEmpty() || page->find(text)) return;
    const auto saved = page->textCursor();
    page->moveCursor(QTextCursor::Start);
    if (!page->find(text)) {
      page->setTextCursor(saved);
      QMessageBox::information(this, "Find", "No matches in this document.");
    }
  }

public:
  Desk() {
    setCentralWidget(area);
    area->setBackground(QColor("#c8d8d5"));
    statusBar()->setSizeGripEnabled(false);
    auto *file = menuBar()->addMenu("File");
    auto *edit = menuBar()->addMenu("Edit");
    auto *windows = menuBar()->addMenu("Window");
    auto *bar = addToolBar("Documents");
    bar->setMovable(false);
    auto action = [bar](QMenu *menu, const char *label, auto run) {
      auto *item = menu->addAction(label, run);
      bar->addAction(item);
      return item;
    };
    action(file, "New", [this] { open(); });
    action(file, "Open", [this] { reopen(); });
    action(file, "Save", [this] { if (current()) current()->save(); })
        ->setShortcut(QKeySequence("Ctrl+S"));
    file->addAction("Close", area, &QMdiArea::closeActiveSubWindow);
    bar->addSeparator();
    action(edit, "Undo", [this] { if (current()) current()->undo(); });
    action(edit, "Redo", [this] { if (current()) current()->redo(); });
    action(edit, "Find", [this] { find(); })->setShortcut(QKeySequence("Ctrl+F"));
    edit->addAction("Select all", this, [this] { if (current()) current()->selectAll(); });
    bar->addSeparator();
    action(windows, "Tile", [this] { area->tileSubWindows(); });
    windows->addAction("Cascade", area, &QMdiArea::cascadeSubWindows);
    windows->addAction("Next document", area, &QMdiArea::activateNextSubWindow);
    connect(area, &QMdiArea::subWindowActivated, this, &Desk::updateStatus);

    // Batch paints and let linuxfb flush its backing store before sampling.
    // The browser receives a bounded summary, never the document text.
    frame.setSingleShot(true);
    connect(&frame, &QTimer::timeout, this, [this] {
      auto *page = current();
      const auto cursor = page ? page->textCursor() : QTextCursor();
      std::fprintf(stderr, "widgets:%d:%d:%d:%d:%d:%d\n",
                   page ? page->id : 0, int(area->subWindowList().size()),
                   page ? page->document()->characterCount()-1 : 0,
                   cursor.selectionEnd()-cursor.selectionStart(),
                   page && page->document()->isModified(),
                   QApplication::activeModalWidget() != nullptr);
    });
    qApp->installEventFilter(this);
    resize(QApplication::primaryScreen()->size());
    showFullScreen();
    open();
  }

protected:
  bool eventFilter(QObject *watched, QEvent *event) override {
    if (event->type() == QEvent::Paint && !frame.isActive()) frame.start(24);
    return QMainWindow::eventFilter(watched, event);
  }
};

int main(int argc, char **argv) {
  qputenv("LANG", "C.UTF-8");
  qputenv("FONTCONFIG_FILE", FONTS);
  qputenv("QT_PLUGIN_PATH", PLUGINS);
  qputenv("QT_QPA_PLATFORM", "linuxfb:fb=/dev/fb0");
  qputenv("QT_QPA_FB_HIDECURSOR", "1");
  qputenv("QT_QPA_EVDEV_KEYBOARD_PARAMETERS", "/dev/input/event0");
  qputenv("QT_QPA_EVDEV_MOUSE_PARAMETERS", "/dev/input/event2:abs:nocompress");
  QApplication app(argc, argv);
  QApplication::setStyle("Fusion");
  QApplication::setCursorFlashTime(0);
  QApplication::setFont(QFont("DejaVu Sans", 10));
  auto palette = app.palette();
  palette.setColor(QPalette::Highlight, QColor("#146759"));
  app.setPalette(palette);
  QPixmap icon(16, 16);
  icon.fill(Qt::transparent);
  QPainter pen(&icon);
  pen.fillRect(2, 1, 12, 14, QColor("#fffef9"));
  pen.setPen(QColor("#125449"));
  pen.drawRect(2, 1, 11, 13);
  for (int y : {5, 8, 11}) pen.drawLine(4, y, 11, y);
  pen.end();
  app.setWindowIcon(icon);
  app.setStyleSheet(
    "QMenuBar,QToolBar { background:#173d3a; color:white; spacing:3px; border:none; }"
    "QMenuBar::item { padding:5px 12px; }"
    "QToolBar { padding:4px; background:#e9f1ef; }"
    "QToolButton { padding:5px 9px; color:#194741; border:1px solid transparent; }"
    "QToolButton:pressed, QMenuBar::item:selected { background:#317469; color:white; }"
    "QStatusBar { background:#e9f1ef; color:#194741; padding:2px; }"
    "QPlainTextEdit { background:#fffef9; color:#233935; border:none; selection-background-color:#157564; }");
  Desk desk;
  return app.exec();
}
