package com.orbit.pluginruntime

import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView

/**
 * 1. 左侧抽屉原生「插件」折叠分组：
 *    100% 由 Jetpack Compose 绘制（图标、标题、子行与独立可点击数字角标），
 *    触感、圆角与深曜石色阶完全融入 Orbit 现有左抽屉。
 */
@Composable
fun PluginDrawerSection(
    rows: List<SidebarSlotRow>,
    onRowClick: (SidebarSlotRow) -> Unit,
    onBadgeClick: (SidebarSlotRow, SlotBadgeDescriptor) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (rows.isEmpty()) return
    var expanded by remember { mutableStateOf(true) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable { expanded = !expanded }
                .padding(horizontal = 6.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "插件",
                style = MaterialTheme.typography.labelMedium,
                color = Color(0xFF9AA4B5),
            )
            Text(
                text = if (expanded) "▾ 收起" else "▸ 展开",
                style = MaterialTheme.typography.labelSmall,
                color = Color(0xFF687385),
            )
        }

        if (expanded) {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = Color(0xFF11141B),
                border = androidx.compose.foundation.BorderStroke(1.dp, Color(0x14FFFFFF)),
            ) {
                Column(
                    modifier = Modifier.padding(4.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    for (row in rows) {
                        if (row.kind == "separator") {
                            HorizontalDivider(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                color = Color(0x14FFFFFF),
                            )
                        } else {
                            PluginDrawerRowItem(
                                row = row,
                                onRowClick = { onRowClick(row) },
                                onBadgeClick = { badge -> onBadgeClick(row, badge) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PluginDrawerRowItem(
    row: SidebarSlotRow,
    onRowClick: () -> Unit,
    onBadgeClick: (SlotBadgeDescriptor) -> Unit,
) {
    val bgColor = if (row.active) Color(0xFF1E2430) else Color.Transparent
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(bgColor)
            .clickable(onClick = onRowClick)
            .padding(horizontal = 10.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(18.dp)
                    .clip(CircleShape)
                    .background(Color(0xFF171B24)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = (row.icon.name ?: row.label).take(1).uppercase(),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFF7DD3FC),
                )
            }
            Text(
                text = row.label,
                color = Color(0xFFF3F5F8),
                fontSize = 13.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        val badge = row.badge
        if (badge != null) {
            val (bg, fg) = when (badge.tone) {
                "danger" -> Color(0x2EFB7185) to Color(0xFFFDA4AF)
                "amber" -> Color(0xFFF59E0B) to Color(0xFF090B0F)
                "success" -> Color(0x2934D399) to Color(0xFF6EE7B7)
                else -> Color(0xFF1E2430) to Color(0xFFF3F5F8)
            }
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(bg)
                    .then(
                        if (badge.clickable) {
                            Modifier.clickable { onBadgeClick(badge) }
                        } else {
                            Modifier
                        },
                    )
                    .padding(horizontal = 8.dp, vertical = 2.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = badge.text,
                    color = fg,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

/**
 * 2. 全屏插件界面容器：
 *    顶部导航栏（返回手势、动态标题、多主机切换胶囊、重载/撤销菜单）由 Compose 原生托管，
 *    主体无缝挂载共享离线 WebView Portal。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PluginFullScreenHost(
    title: String,
    activeServerLabel: String,
    availableHosts: List<HostSummaryPayload>,
    webViewPool: PluginWebViewPool,
    onSelectHost: (String) -> Unit,
    onReloadPlugin: () -> Unit,
    onRevokeApproval: () -> Unit,
    onNavigateBack: () -> Unit,
) {
    BackHandler(onBack = onNavigateBack)
    var hostMenuExpanded by remember { mutableStateOf(false) }
    var moreMenuExpanded by remember { mutableStateOf(false) }

    Scaffold(
        containerColor = Color(0xFF090B0F),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = Color(0xFF11141B),
                    titleContentColor = Color(0xFFF3F5F8),
                ),
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Text("←", color = Color(0xFFF3F5F8), fontSize = 18.sp)
                    }
                },
                title = {
                    Text(
                        text = title,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                actions = {
                    if (availableHosts.isNotEmpty()) {
                        Box {
                            Surface(
                                shape = CircleShape,
                                color = Color(0xFF171B24),
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .clickable { hostMenuExpanded = true },
                            ) {
                                Text(
                                    text = "● $activeServerLabel ▾",
                                    color = Color(0xFFF3F5F8),
                                    fontSize = 11.5.sp,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                )
                            }
                            DropdownMenu(
                                expanded = hostMenuExpanded,
                                onDismissRequest = { hostMenuExpanded = false },
                            ) {
                                availableHosts.forEach { host ->
                                    DropdownMenuItem(
                                        text = { Text("${host.label} (${host.status})") },
                                        onClick = {
                                            hostMenuExpanded = false
                                            onSelectHost(host.serverId)
                                        },
                                    )
                                }
                            }
                        }
                    }

                    Box {
                        IconButton(onClick = { moreMenuExpanded = true }) {
                            Text("⋮", color = Color(0xFFF3F5F8), fontSize = 18.sp)
                        }
                        DropdownMenu(
                            expanded = moreMenuExpanded,
                            onDismissRequest = { moreMenuExpanded = false },
                        ) {
                            DropdownMenuItem(
                                text = { Text("重载插件目录") },
                                onClick = {
                                    moreMenuExpanded = false
                                    onReloadPlugin()
                                },
                            )
                            DropdownMenuItem(
                                text = { Text("撤销此主机运行授权") },
                                onClick = {
                                    moreMenuExpanded = false
                                    onRevokeApproval()
                                },
                            )
                        }
                    }
                },
            )
        },
    ) { innerPadding ->
        SharedPluginWebViewContainer(
            webViewPool = webViewPool,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        )
    }
}

/**
 * 3. 原生 `ModalBottomSheet` 承载 `openPopover()`（限高 80% 屏幕，保留顶部拖拽手柄与底部安全区）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PluginPopoverBottomSheet(
    title: String?,
    webViewPool: PluginWebViewPool,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = Color(0xFF11141B),
        contentColor = Color(0xFFF3F5F8),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.80f)
                .navigationBarsPadding(),
        ) {
            if (!title.isNullOrEmpty()) {
                Text(
                    text = title,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFFF3F5F8),
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                )
            }
            SharedPluginWebViewContainer(
                webViewPool = webViewPool,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

@Composable
private fun SharedPluginWebViewContainer(
    webViewPool: PluginWebViewPool,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val container = remember(context) { FrameLayout(context) }

    DisposableEffect(webViewPool, container) {
        webViewPool.attachToContainer(container)
        onDispose {
            webViewPool.detachFromContainer(container)
        }
    }

    AndroidView(
        factory = { container },
        modifier = modifier,
    )
}

/**
 * 4. 首次执行授权（Fail-Closed）原生安全弹窗，展示队列进度（如 `1 / 2`）与 SHA-256 校验摘要。
 */
@Composable
fun PluginApprovalDialog(
    queueState: ApprovalQueueState,
    bundleHashShort: String?,
    onDecision: (Long, PluginExecutionDecision) -> Unit,
) {
    val req = queueState.current ?: return
    AlertDialog(
        onDismissRequest = { onDecision(req.id, PluginExecutionDecision.DENIED) },
        containerColor = Color(0xFF141822),
        titleContentColor = Color(0xFFF3F5F8),
        textContentColor = Color(0xFF9AA4B5),
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "允许运行插件界面？",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                )
                if (queueState.totalInBatch > 1) {
                    Text(
                        text = "${queueState.step} / ${queueState.totalInBatch}",
                        fontSize = 11.sp,
                        color = Color(0xFF7DD3FC),
                    )
                }
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "主机 ${req.serverId} 请求运行插件「${req.pluginId}」的客户端界面代码。",
                    fontSize = 13.5.sp,
                )
                if (!bundleHashShort.isNullOrEmpty()) {
                    Text(
                        text = "SHA-256: $bundleHashShort ✓",
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        color = Color(0xFF6EE7B7),
                        modifier = Modifier
                            .border(1.dp, Color(0x5534D399), RoundedCornerShape(6.dp))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "安全隔离已启用：代码仅在离线沙箱运行，禁止读写本地文件及直连外网，但可经当前主机连接调用插件服务端 RPC。",
                    fontSize = 12.sp,
                    color = Color(0xFF788496),
                )
            }
        },
        confirmButton = {
            Button(onClick = { onDecision(req.id, PluginExecutionDecision.ALLOWED) }) {
                Text("允许在此主机运行")
            }
        },
        dismissButton = {
            OutlinedButton(onClick = { onDecision(req.id, PluginExecutionDecision.DENIED) }) {
                Text("暂不允许")
            }
        },
    )
}
