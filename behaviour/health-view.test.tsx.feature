Feature: Monitor health view

  @UC-MONITOR-10
  Scenario: I expand Health
    When I expand Health
    Then the crash line and modules table appear

  @UC-MONITOR-11
  Scenario: I shrink Health
    When I shrink Health
    Then memory and network remain visible
